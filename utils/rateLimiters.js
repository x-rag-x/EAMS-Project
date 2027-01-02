const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const cfg = require('../config');
const { verifyBoardSelfCookie } = require('./boardCookie');
const { isCampusAddress, CAMPUS_WRONG_PASSWORDS } = require('./campusNetwork');
const shouldSkipInDevOrPayloadTest = () => process.env.NODE_ENV === 'development' || (process.env.NODE_ENV === 'test' && process.env.DISABLE_RATE_LIMIT_IN_TEST === 'true');

// Rate limiters for sensitive endpoints and operations

// The whole college can mark within one period from one address: two tries each. Every person also has their own limit.
const CAMPUS_MARKS_PER_ADDRESS = Math.max(1000, cfg.CAMPUS_PEOPLE * 2);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many authentication attempts. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Self-service password change limiter on PUT /api/users/:id (L11)
const selfPasswordChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many password change attempts. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const deleteAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 5,
  message: { error: 'Too many delete verification attempts. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Attendance marking limiters: keyed per authenticated user trackId, with high-ceiling IP backstops for campus Wi-Fi / NAT
const liveSessionMarkLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 10,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many attendance marking attempts for this account. Please try again after 10 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// High per-IP ceiling backstop to accommodate entire classrooms/lecture halls sharing one NAT IP
const liveSessionMarkIpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: CAMPUS_MARKS_PER_ADDRESS,
  message: { error: 'Too many attendance marking attempts from this network. Please try again after 10 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// One phone with network may hand over marks for a few classmates (services/lateMark.js)
const lateMarkLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 20,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many late marks sent from this account. Please try again after 10 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const criticalDeleteLimiter = rateLimit({
  windowMs: 30 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 2,
  message: { error: 'Too many bulk deletion requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const attendanceClearLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 2,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many attendance clear requests. Please try again after 1 hour.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const qrAttendanceLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 15,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many QR attendance requests for this account. Please wait a moment.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// High per-IP ceiling backstop for QR scans across campus Wi-Fi
const qrAttendanceIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: CAMPUS_MARKS_PER_ADDRESS,
  message: { error: 'Too many QR attendance requests from this network. Please wait a moment.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const attendanceMarkLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 60,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many attendance marking requests for this account. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// High per-IP ceiling backstop for teacher submissions
const attendanceMarkIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 1000,
  message: { error: 'Too many attendance marking requests from this network. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const attendanceUpdateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 60,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many attendance update requests for this account. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// High per-IP ceiling backstop for attendance updates
const attendanceUpdateIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 1000,
  message: { error: 'Too many attendance update requests from this network. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// 70+ boards on one address sign in together after a power cut, so a board with only its cookie has its own count.
// A request that brings a login code always counts by address: a cookie must not give extra guesses.
const boardHandshakeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  max: 25,
  skipSuccessfulRequests: true,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => {
    const { loginCode, boardApiKey, key } = req.body || {};
    return loginCode || boardApiKey || key || req.headers['x-board-key'] ? req.ip : boardCookieKey(req);
  },
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many handshake attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const bearerOf = (req) => {
  const h = String(req.headers?.authorization || '');
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
};

/** The board that is asking, from its signed cookie. Anything else counts by network address. */
function boardCookieKey(req) {
  const own = verifyBoardSelfCookie(req);
  return own ? `board:${String(own.deviceId).toUpperCase()}` : req.ip;
}

/** The same, also from the token of the board. */
function boardKey(req) {
  const own = boardCookieKey(req);
  if (own !== req.ip) return own;
  try {
    const dec = jwt.verify(bearerOf(req), cfg.BOARD_JWT_SECRET, { algorithms: ['HS256'] });
    if (dec && dec.aud === 'board' && dec.deviceId) return `board:${String(dec.deviceId).toUpperCase()}`;
  } catch (_err) { /* not a board token */ }
  return req.ip;
}

// All boards of a college share one address, so each board has its own count and the address a high ceiling
const boardStatusPollLimiter = [
  rateLimit({
    windowMs: 5 * 60 * 1000, // minutes
    max: 10000,
    skip: shouldSkipInDevOrPayloadTest,
    message: { error: 'Too many board status requests from this network. Please slow down.' },
    standardHeaders: true,
    legacyHeaders: false,
  }),
  rateLimit({
    windowMs: 5 * 60 * 1000, // minutes
    max: 300,
    skip: shouldSkipInDevOrPayloadTest,
    keyGenerator: boardKey,
    validate: { keyGeneratorIpFallback: false },
    message: { error: 'Too many board status requests. Please slow down.' },
    standardHeaders: true,
    legacyHeaders: false,
  })
];

// A known board does this at every start and has its own count; screens nobody knows share the count of their address
const boardSelfRegisterLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: boardCookieKey,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many board self-registration attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const boardPairCodeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many pairing code attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Wrong passwords per address (M7). Only answers of 401 count, so many correct sign-ins at one moment are let in.
 * Sign-ins still being checked have their own cap, so a burst cannot get many guesses in before the first is counted.
 * One username is limited by loginUsernameLimiter, whatever the address.
 */
function wrongPasswordLimiter({ windowMs, max, campusMax, maxInFlight }) {
  const store = new rateLimit.MemoryStore();
  store.init({ windowMs });
  const inFlight = new Map();
  return async function limitWrongPasswords(req, res, next) {
    if (shouldSkipInDevOrPayloadTest()) return next();
    try {
      const key = req.ip;
      const [hit, campus] = await Promise.all([store.get(key), isCampusAddress(key)]);
      const limit = campus ? Math.max(max, campusMax) : max;
      const failed = hit ? hit.totalHits : 0;
      const waiting = inFlight.get(key) || 0;
      res.setHeader('RateLimit-Limit', limit);
      res.setHeader('RateLimit-Remaining', Math.max(0, limit - failed));
      if (failed >= limit) {
        res.setHeader('Retry-After', Math.max(1, Math.ceil((hit.resetTime.getTime() - Date.now()) / 1000)));
        return res.status(429).json({ error: 'Too many failed login attempts from this network, please try again after 15 minutes.' });
      }
      if (waiting >= maxInFlight) {
        res.setHeader('Retry-After', 30);
        return res.status(429).json({ error: 'Many people are signing in right now. Please try again in a minute.' });
      }
      inFlight.set(key, waiting + 1);
      res.once('finish', () => { if (res.statusCode === 401) store.increment(key); });
      res.once('close', () => {
        const left = (inFlight.get(key) || 1) - 1;
        if (left > 0) inFlight.set(key, left); else inFlight.delete(key);
      });
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
const loginLimiter = wrongPasswordLimiter({ windowMs: 15 * 60 * 1000, max: 150, campusMax: CAMPUS_WRONG_PASSWORDS, maxInFlight: 1000 });

// Forgot password. Keyed by network and username, so one person cannot use up the tries of a whole campus.
const forgotKey = (req) => `${req.ip}|${String(req.body?.username || req.body?.resetId || '').toLowerCase().slice(0, 120)}`;
const forgotStartLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: forgotKey,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many password requests. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
const forgotCodeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: forgotKey,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many tries. Please ask for a new code after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// S6.3 / Proposal D1: 10 failed / 15 min per username
const loginUsernameLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  max: 10,
  skipSuccessfulRequests: true,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => {
    const id = (req.body?.identifier || req.body?.username || '').toLowerCase().trim();
    return id || req.ip;
  },
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many failed login attempts for this account, please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Device Registration & Trust rate limiters
const deviceTicketGenerateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  max: 30, // / 15 min per advisor
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many registration tickets generated. Please wait 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/** The registration ticket, from a token this server signed. A wrong or missing token counts by network address. */
function deviceTicketKey(req) {
  try {
    const dec = jwt.verify(bearerOf(req) || String(req.body?.regToken || ''), cfg.JWT_SECRET, { algorithms: ['HS256'] });
    if (dec && dec.type === 'device_registration' && dec.ticketId) return `ticket:${dec.ticketId}`;
  } catch (_err) { /* not a registration token */ }
  return req.ip;
}

// A whole class registers phones on one campus address: 10 tries per ticket, and a high ceiling per address
const deviceClaimIpLimiter = [
  rateLimit({
    windowMs: 15 * 60 * 1000, // minutes
    max: 600,
    skip: shouldSkipInDevOrPayloadTest,
    message: { error: 'Too many registration claim attempts from this network. Please wait 15 minutes.' },
    standardHeaders: true,
    legacyHeaders: false,
  }),
  rateLimit({
    windowMs: 15 * 60 * 1000, // minutes
    max: 10,
    skip: shouldSkipInDevOrPayloadTest,
    keyGenerator: deviceTicketKey,
    validate: { keyGeneratorIpFallback: false },
    message: { error: 'Too many registration claim attempts. Please wait 15 minutes.' },
    standardHeaders: true,
    legacyHeaders: false,
  })
];

const deviceVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  max: 5,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.params?.id || req.body?.ticketId || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many verification attempts for this ticket. Please wait.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const deviceReplacementLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000, // hours
  max: 3, // / day per student
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Maximum device replacement requests reached for today (max 3/day).' },
  standardHeaders: true,
  legacyHeaders: false,
});

const registryExportLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  max: 30, // exports per 5 minutes per user/IP
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Export rate limit reached. Please wait a few minutes before generating more files.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const repShareRequestLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 30,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many Rep Share delegation requests for this account. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const repShareSubmitLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  skip: shouldSkipInDevOrPayloadTest,
  max: 20,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many Rep Share submission attempts for this account. Please wait a moment.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Almost every page asks for these on load, before anybody is signed in, and a college shares one address.
// The answers come from memory, so the address gets a high ceiling. A caller that names its device also has its own count.
const publicSettingsLimiter = [
  rateLimit({
    windowMs: 1 * 60 * 1000, // minute
    max: 3000,
    skip: shouldSkipInDevOrPayloadTest,
    message: { error: 'Too many settings requests from this network. Please try again in a minute.' },
    standardHeaders: true,
    legacyHeaders: false,
  }),
  rateLimit({
    windowMs: 1 * 60 * 1000, // minute
    max: 60,
    skip: (req) => shouldSkipInDevOrPayloadTest() || !req.headers['x-device-id'],
    keyGenerator: (req) => `${req.ip}|${String(req.headers['x-device-id']).slice(0, 128)}`,
    validate: { keyGeneratorIpFallback: false },
    message: { error: 'Too many settings requests from this device. Please try again in a minute.' },
    standardHeaders: true,
    legacyHeaders: false,
  })
];

const settingsVersionLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // minute
  max: 600, // high ceiling for campus NAT IPs polling version changes
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many version poll requests. Please try again shortly.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Leave, OD, Files, Participation, and Trust Rate Limiters (Audit S15)
const leaveApplyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  max: 20,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many leave requests submitted. Please wait a few minutes before applying again.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const odCreateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  max: 20,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many OD requests submitted. Please wait a few minutes before submitting again.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const odEventCreateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  max: 20,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many event registration requests. Please wait a moment.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const eventCreateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many event changes. Please wait a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const eventCheckinLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many check-in attempts. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const eventRegisterLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many registration attempts. Please wait a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const fileUploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  max: 30,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many file upload requests. Please wait a moment before uploading more files.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Runs after the sign-in check. A board streams with the token of its cast (req.streamRoom), and one video takes many
// range requests, so each room has its own count: the board plus the live view of the teacher.
const fileStreamLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  max: (req) => (req.streamRoom ? 300 : 100),
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => (req.streamRoom && `room:${req.streamRoom}`) || req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many file download requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const trustActionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // minutes
  max: 30,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many trust management requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const studentAccessLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many sign-in access changes. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const participationLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // minutes
  max: 50,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many participation requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const studentSearchLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 60,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many search requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});


const scratchpadLimiter = rateLimit({
  windowMs: 60 * 1000,
  skip: shouldSkipInDevOrPayloadTest,
  max: 60,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many scratchpad requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const scratchpadShareLimiter = rateLimit({
  windowMs: 60 * 1000,
  skip: shouldSkipInDevOrPayloadTest,
  max: 30,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many scratchpad sharing requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const recountLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  skip: shouldSkipInDevOrPayloadTest,
  max: 5,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many recount requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// URL plan Task 5: record codes in page addresses (/api/links). Pages create one per opened record popup.
const linkCodeLimiter = rateLimit({
  windowMs: 60 * 1000,
  skip: shouldSkipInDevOrPayloadTest,
  max: 120,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many link requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Bulk imports: sharing, chat, approvals, mail queue and window changes (per signed-in user)
const bulkActionLimiter = rateLimit({
  windowMs: 60 * 1000,
  skip: shouldSkipInDevOrPayloadTest,
  max: 120,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many bulk import actions. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Bulk imports: sending queued login emails and restore operations (heavy)
const bulkHeavyLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  skip: shouldSkipInDevOrPayloadTest,
  max: 20,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many requests of this kind. Please wait a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// AutoGen v2 limiters: pre-flight condition test & background solver start
const autoGenTestLimiter = rateLimit({
  windowMs: 60 * 1000,
  skip: shouldSkipInDevOrPayloadTest,
  max: 30,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many AutoGen pre-flight test requests. Please wait a minute.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const autoGenStartLimiter = rateLimit({
  windowMs: 60 * 1000,
  skip: shouldSkipInDevOrPayloadTest,
  max: 15,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error: 'Too many AutoGen solver start requests. Please wait a minute.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Grievance desk (muster-features G-S7), per signed-in user
const perUser = (windowMs, max, error) => rateLimit({
  windowMs,
  max,
  skip: shouldSkipInDevOrPayloadTest,
  keyGenerator: (req) => req.user?.trackId || req.user?._id?.toString() || req.ip,
  validate: { keyGeneratorIpFallback: false },
  message: { error, code: 'RATE_LIMITED' },
  standardHeaders: true,
  legacyHeaders: false,
});
const grievanceFileLimiter = perUser(60 * 60 * 1000, 5, 'You can file 5 grievances an hour. Please try again later.');
const grievanceMessageLimiter = perUser(60 * 60 * 1000, 30, 'Too many messages. Please try again later.');
const grievanceAdminLimiter = perUser(60 * 60 * 1000, 120, 'Too many grievance actions. Please try again later.');

// Student password resets (muster-features Students): 10 an hour per admin
const studentResetLimiter = perUser(60 * 60 * 1000, 10, 'Too many password resets. Please try again later.');

// Class plan topic and notes: saved when the teacher leaves a field
const slotPlanLimiter = perUser(60 * 1000, 40, 'You are saving too often. Please wait a moment.');

// Client-reported activity logs (M17): prevent audit log flood/spam
const clientLogLimiter = perUser(60 * 1000, 30, 'Too many client log requests. Please slow down.');
const controllerNoticeLimiter = perUser(10 * 60 * 1000, 30, 'Too many controller notice/broadcast requests. Please wait a few minutes.');

module.exports = {
  forgotStartLimiter,
  forgotCodeLimiter,
  slotPlanLimiter,
  clientLogLimiter,
  selfPasswordChangeLimiter,
  studentResetLimiter,
  grievanceFileLimiter,
  grievanceMessageLimiter,
  grievanceAdminLimiter,
  bulkActionLimiter,
  bulkHeavyLimiter,
  autoGenTestLimiter,
  autoGenStartLimiter,
  linkCodeLimiter,
  scratchpadLimiter,
  scratchpadShareLimiter,
  recountLimiter,
  studentSearchLimiter,
  repShareRequestLimiter,
  repShareSubmitLimiter,
  registryExportLimiter,
  authLimiter,
  deleteAuthLimiter,
  liveSessionMarkLimiter,
  liveSessionMarkIpLimiter,
  lateMarkLimiter,
  criticalDeleteLimiter,
  attendanceClearLimiter,
  qrAttendanceLimiter,
  qrAttendanceIpLimiter,
  attendanceMarkLimiter,
  attendanceMarkIpLimiter,
  attendanceUpdateLimiter,
  attendanceUpdateIpLimiter,
  boardHandshakeLimiter,
  boardStatusPollLimiter,
  boardSelfRegisterLimiter,
  boardPairCodeLimiter,
  loginLimiter,
  loginUsernameLimiter,
  deviceTicketGenerateLimiter,
  deviceClaimIpLimiter,
  deviceVerifyLimiter,
  deviceReplacementLimiter,
  publicSettingsLimiter,
  settingsVersionLimiter,
  leaveApplyLimiter,
  odCreateLimiter,
  eventCreateLimiter,
  eventCheckinLimiter,
  eventRegisterLimiter,
  odEventCreateLimiter,
  fileUploadLimiter,
  fileStreamLimiter,
  trustActionLimiter,
  participationLimiter,
  studentAccessLimiter,
  controllerNoticeLimiter,
};

