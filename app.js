'use strict';

/**
 * app.js
 * Core Express Application Construction & Middleware Pipeline
 * Exported for testing with supertest and instantiated by server.js.
 */

require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const helmet = require('helmet');
const cors = require('cors');
const crypto = require('crypto');
const zlib = require('zlib');
const path = require('path');
const fs = require('fs');
const compression = require('compression');
const cfg = require('./config');

// In non-test environments or when explicitly requested in tests, connect to DB
if (process.env.NODE_ENV !== 'test' || process.env.CONNECT_DB === 'true') {
  require('./config/db');
  require('./utils/serverState');
}

const app = express();

// Prevent NoSQL query-operator injection from nested query parameters (Checklist N10)
app.set('query parser', 'simple');

// Test-only mock user injector (L12: requires explicit second opt-in flag in addition to NODE_ENV=test)
if (process.env.NODE_ENV === 'test' && process.env.ALLOW_TEST_USER_HEADER === 'true') {
  app.use((req, res, next) => {
    if (req.headers['x-test-user']) {
      try {
        req.user = JSON.parse(req.headers['x-test-user']);
      } catch (_) {}
    }
    next();
  });
}

// Trust reverse proxy if explicitly enabled, running on Railway, or in production (unless explicitly false)
const isBehindProxy = process.env.TRUST_PROXY === 'true' ||
  Boolean(process.env.RAILWAY_ENVIRONMENT) ||
  Boolean(process.env.RAILWAY_STATIC_URL) ||
  (cfg.NODE_ENV === 'production' && process.env.TRUST_PROXY !== 'false');

if (isBehindProxy) {
  app.set('trust proxy', 1);
} else {
  app.set('trust proxy', false);
}

// Nonce generation middleware for Content Security Policy
app.use((req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
  next();
});

function safeWsOriginForReq(proto) {
  return (req) => {
    const rawHost = req && typeof req.get === 'function' ? String(req.get('host') || '').trim() : '';
    if (!rawHost || !/^[A-Za-z0-9.\-:]+$/.test(rawHost)) return "'self'";
    return `${proto}://${rawHost}`;
  };
}

// Local tools talk to localhost while developing. A production page has no reason to.
const isProdEnv = cfg.NODE_ENV === 'production';
const LOCAL_HTTP = isProdEnv ? [] : ['http://localhost:*', 'http://127.0.0.1:*'];
const LOCAL_WS = isProdEnv ? [] : ['ws://localhost:*', 'wss://localhost:*', 'ws://127.0.0.1:*', 'wss://127.0.0.1:*'];

// Configure global application middleware (M22: pinned CDN paths & restricted connect-src without ws:/wss: wildcards)
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:    ["'self'"],
      scriptSrc:     ["'self'", (req, res) => `'nonce-${res.locals.cspNonce}'`, "'unsafe-inline'", "https://unpkg.com/qrcode-generator@1.4.4/", "https://unpkg.com/leaflet@1.9.4/"],
      scriptSrcElem: ["'self'", (req, res) => `'nonce-${res.locals.cspNonce}'`, "'unsafe-inline'", "https://unpkg.com/qrcode-generator@1.4.4/", "https://unpkg.com/leaflet@1.9.4/"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc:      ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://unpkg.com/leaflet@1.9.4/"],
      styleSrcElem:  ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://unpkg.com/leaflet@1.9.4/"],
      styleSrcAttr:  ["'unsafe-inline'"],
      fontSrc:       ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc:        ["'self'", "data:", "blob:", ...LOCAL_HTTP, "https://*.tile.openstreetmap.org", "https://*.basemaps.cartocdn.com", "https://server.arcgisonline.com", "https://unpkg.com/leaflet@1.9.4/"],
      mediaSrc:      ["'self'", "blob:"],
      frameSrc:      ["'self'", "https://www.youtube-nocookie.com", "https://www.youtube.com", "https://player.vimeo.com", "https://drive.google.com", "https://docs.google.com"],
      connectSrc:    ["'self'", ...LOCAL_HTTP, ...LOCAL_WS, safeWsOriginForReq('wss'), safeWsOriginForReq('ws'), "https://*.tile.openstreetmap.org", "https://*.basemaps.cartocdn.com", "https://server.arcgisonline.com"],
      upgradeInsecureRequests: null,
    },
  },
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));

// S7 / M22: Tighten CSP for migrated portals
const { pageFor, isStrictCspPath, assetRedirect } = require('./utils/pageRoutes');
app.use((req, res, next) => {
  // Every student address (/student, /student/att, /student/req/od ...) and QR attendance (URL plan Task 2)
  if (isStrictCspPath(req.path)) {
    const nonce = res.locals.cspNonce;
    const rawHost = typeof req.get === 'function' ? String(req.get('host') || '').trim() : '';
    const sameHostWs = (rawHost && /^[A-Za-z0-9.\-:]+$/.test(rawHost)) ? `wss://${rawHost} ws://${rawHost}` : '';
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      `script-src-elem 'self' 'nonce-${nonce}'`,
      "script-src-attr 'none'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "style-src-elem 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "style-src-attr 'unsafe-inline'",
      "font-src 'self' https://fonts.gstatic.com data:",
      `img-src 'self' data: blob: ${LOCAL_HTTP.join(' ')} https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com https://server.arcgisonline.com`.replace(/\s+/g, ' '),
      `connect-src 'self' ${[...LOCAL_HTTP, ...LOCAL_WS].join(' ')} ${sameHostWs} https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com https://server.arcgisonline.com`.replace(/\s+/g, ' ')
    ].join('; '));
  }
  next();
});

// A JSON answer or a script file is never shown as a page, so it gets a one-line rule that allows nothing. The full
// page rule is 1.3 KB and was sent with every one of the ~100 requests a page makes.
const NOTHING_CSP = "default-src 'none'; frame-ancestors 'none'";
app.use((req, res, next) => {
  if (/^\/(?:js|css)\/.+\.(?:js|css)$/.test(req.path)) res.setHeader('Content-Security-Policy', NOTHING_CSP);
  else if (req.path.startsWith('/api/')) {
    const json = res.json;
    res.json = function (body) { if (!res.headersSent) res.setHeader('Content-Security-Policy', NOTHING_CSP); return json.call(this, body); };
  }
  next();
});

app.use(cors({ origin: cfg.CORS_ORIGIN, credentials: true }));

const { normalizeRequestId, headerRulesMiddleware } = require('./middleware/headerRules');
const { incrementInFlight, decrementInFlight } = require('./utils/serverState');

// Track live in-flight HTTP requests for Control -> Maintenance diagnostics
app.use((req, res, next) => {
  incrementInFlight();
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    decrementInFlight();
  };
  res.on('finish', done);
  res.on('close', done);
  next();
});

// Attach unique request ID for distributed tracing and secure error reporting
app.use((req, res, next) => {
  req.id = normalizeRequestId(req.headers['x-request-id']);
  res.setHeader('X-Request-Id', req.id);
  next();
});
app.use(headerRulesMiddleware);

// Allow up to 15MB for authorized export request snapshots (PDF/XLSX base64), keep 1MB globally
const exportJsonParser = express.json({ limit: '15mb' });
function requireAuthHeaderForLargeBody(req, res, next) {
  if (!req.headers || !req.headers.authorization || !String(req.headers.authorization).startsWith('Bearer ')) {
    return next();
  }
  return exportJsonParser(req, res, next);
}
app.use('/api/export/request', requireAuthHeaderForLargeBody);
app.use('/api/export/cache', requireAuthHeaderForLargeBody);
// JSON body parsing with 1MB limit and malformed JSON handler
app.use(express.json({ limit: '1mb' }));
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Malformed JSON payload' });
  }
  next(err);
});

// Global input guard (IV0-T1: operator refusal, prototype keys, depth & query checks)
const inputGuard = require('./middleware/inputGuard');
app.use(inputGuard);

const APP_VERSION = require('./package.json').version || '1.0.0';

// Public Health & Operational Probes (Checklist R4)
app.get('/healthz', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ ok: true, status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
});

// For the host's health check, which keeps running after a deployment and restarts a server that fails it.
// It waits for the first database connection, then stays well through a short database fault: a restart would not help.
let databaseSeen = mongoose.connection.readyState === 1;
mongoose.connection.once('connected', () => { databaseSeen = true; });
app.get('/livez', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(databaseSeen ? 200 : 503).json({ ok: databaseSeen, status: databaseSeen ? 'live' : 'starting' });
});

app.get('/readyz', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const isConnected = mongoose.connection && mongoose.connection.readyState === 1;
  if (!isConnected) {
    return res.status(503).json({ ok: false, status: 'not_ready', db: 'disconnected' });
  }
  res.status(200).json({ ok: true, status: 'ready', db: 'connected', version: APP_VERSION });
});

const globalBuildVersion = `${APP_VERSION}-${Date.now().toString(36)}`;
const htmlCache = new Map();

function stampUrl(url) {
  if (!url || typeof url !== 'string') return url;
  if (/^(?:https?:)?\/\//i.test(url) || url.startsWith('data:') || url.startsWith('#')) {
    return url;
  }
  const cleanUrl = url.split('?')[0].split('#')[0];
  if (!/\.(?:js|css|svg|png|jpg|jpeg|ico|webp)$/i.test(cleanUrl)) {
    return url;
  }
  const relPath = cleanUrl.replace(/^\/+/, '');
  const iconPage = /^js\/icons\/([a-z]+)\.js$/.exec(relPath);
  if (iconPage) {
    const file = pageIcons.build(iconPage[1]);
    return file ? `${cleanUrl}?v=${file.version}` : url;
  }
  const absPath = path.join(__dirname, 'public', relPath);
  let v = globalBuildVersion;
  try {
    const stat = fs.statSync(absPath);
    v = Math.floor(stat.mtimeMs).toString(36);
  } catch (_) {}
  return `${cleanUrl}?v=${v}`;
}

function stampHtmlAssets(html) {
  return html
    .replace(/(<script\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi, (match, prefix, src, suffix) => {
      return `${prefix}${stampUrl(src)}${suffix}`;
    })
    .replace(/(<link\b[^>]*\bhref=["'])([^"']+)(["'][^>]*>)/gi, (match, prefix, href, suffix) => {
      return `${prefix}${stampUrl(href)}${suffix}`;
    });
}

const pageIcons = require('./services/pageIcons');
const { systemLockGuard } = require('./middleware/systemLockGuard');
const { checkSystemBlockSync } = require('./utils/securityBlockService');

function injectProductionGuardTags(html) {
  const metaTag = '<meta name="muster-env" content="production">';
  const cssTag = `<link rel="stylesheet" href="${stampUrl('/css/prodGuard.css')}">`;
  const jsTag = `<script src="${stampUrl('/js/shared/prodGuard.js')}"></script>`;
  const block = `${metaTag}\n  ${cssTag}\n  ${jsTag}`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}\n  ${block}`);
  }
  return `${block}\n${html}`;
}

// Old attendance links (/index.html?method=att&sid=..&qid=..) go straight to the light attendance page, which has
// its own sign-in form, so a phone on a poor network never downloads the full sign-in page.
app.get(['/', '/index.html', '/signin'], (req, res, next) => {
  if (req.query.method !== 'att' || typeof req.query.sid !== 'string' || typeof req.query.qid !== 'string') return next();
  const q = new URLSearchParams({ sid: req.query.sid, qid: req.query.qid });
  if (typeof req.query.t === 'string') q.set('t', req.query.t);
  res.setHeader('Cache-Control', 'no-store');
  return res.redirect(302, '/attendance?' + q.toString());
});

function serveStampedHtml(filePath, res, req) {
  try {
    const isProd = cfg.NODE_ENV === 'production';
    const stat = fs.statSync(filePath);
    const cached = htmlCache.get(filePath);
    let html;
    if (isProd && cached && cached.mtimeMs === stat.mtimeMs) {
      html = cached.content;
    } else {
      html = fs.readFileSync(filePath, 'utf8');
      html = stampHtmlAssets(html);
      if (isProd) {
        html = injectProductionGuardTags(html);
        htmlCache.set(filePath, { mtimeMs: stat.mtimeMs, content: html });
      } else if (/<head\b[^>]*>/i.test(html)) {
        html = html.replace(/<head\b[^>]*>/i, (match) => `${match}\n  <meta name="muster-env" content="development">`);
      }
    }

    if (isProd && req) {
      const lock = checkSystemBlockSync({ cookieHeader: (req.headers && req.headers.cookie) || '' });
      if (lock && lock.blocked && lock.expiresAtMs) {
        res.setHeader('Cache-Control', 'no-store');
        html = html.replace(
          '<meta name="muster-env" content="production">',
          `<meta name="muster-env" content="production">\n  <meta name="muster-sys-block" content="${lock.expiresAtMs}">`
        );
      }
    }

    // BUG-035: Prevent browsers from serving authenticated portal HTML from back/forward cache after logout
    if (!/\/(index|maintenance|board)\.html$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
    }
    return res.type('html').send(html);
  } catch (err) {
    return res.status(404).send('Not Found');
  }
}

// Intercept HTML page requests to dynamically stamp asset URLs for cache busting
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  let relPath = req.path;
  if (relPath === '/' || relPath === '/signin' || relPath === '/signin/') relPath = '/index.html';
  else if (relPath === '/board' || relPath === '/board/') relPath = '/board.html';
  else if (relPath === '/maintenance' || relPath === '/maintenance/') relPath = '/maintenance.html';
  if (relPath.endsWith('.html')) {
    const publicRoot = path.resolve(__dirname, 'public');
    const normalizedRel = path.posix.normalize('/' + String(relPath).replace(/\\/g, '/'));
    const fullPath = path.resolve(publicRoot, '.' + normalizedRel);
    if (fullPath.startsWith(publicRoot + path.sep) && fs.existsSync(fullPath)) {
      return serveStampedHtml(fullPath, res, req);
    }
  }
  next();
});

// Icon files with only the icons one page draws (services/pageIcons.js)
app.get('/js/icons/:page.js', (req, res, next) => {
  const file = pageIcons.build(req.params.page);
  if (!file) return next();
  const br = /\bbr\b/.test(req.headers['accept-encoding'] || '');
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('Cache-Control', req.query.v === file.version ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (br || /gzip/.test(req.headers['accept-encoding'] || '')) res.setHeader('Content-Encoding', br ? 'br' : 'gzip');
  res.send(br ? file.br : (/gzip/.test(req.headers['accept-encoding'] || '') ? file.gz : file.text));
});

// In-memory compressed copies of js, css and svg. The gzip copy is made on the first request; the Brotli copy
// (about a sixth smaller) is made in the background and used from then on.
const staticGzipCache = new Map();
function addBrotliCopy(fullPath, mtimeMs, raw) {
  zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, (err, out) => {
    const entry = staticGzipCache.get(fullPath);
    if (!err && entry && entry.mtimeMs === mtimeMs) entry.br = out;
  });
}
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const p = req.path;
  if (!/\.(?:js|css|svg)$/i.test(p)) return next();
  const enc = req.headers['accept-encoding'] || '';
  if (!enc.includes('gzip')) return next();
  // An address with ?v= changes when the file changes, so the browser may keep it for a year
  const cacheControl = req.query && req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=86400';

  const publicRoot = path.resolve(__dirname, 'public');
  const normalizedRel = path.posix.normalize('/' + String(p).replace(/\\/g, '/'));
  const fullPath = path.resolve(publicRoot, '.' + normalizedRel);
  if (!fullPath.startsWith(publicRoot + path.sep) || !fs.existsSync(fullPath)) return next();

  try {
    const stat = fs.statSync(fullPath);
    if (stat.size < 1024) return next();

    const ct = p.endsWith('.js') ? 'application/javascript; charset=utf-8' : (p.endsWith('.css') ? 'text/css; charset=utf-8' : 'image/svg+xml');
    const cached = staticGzipCache.get(fullPath);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      const useBr = cached.br && /\bbr\b/.test(enc);
      res.setHeader('Content-Type', ct);
      res.setHeader('Content-Encoding', useBr ? 'br' : 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Cache-Control', cacheControl);
      return res.send(useBr ? cached.br : cached.buffer);
    }

    const raw = fs.readFileSync(fullPath);
    zlib.gzip(raw, (err, gzipped) => {
      if (err || !gzipped) return next();
      if (staticGzipCache.size >= 200) {
        const oldestKey = staticGzipCache.keys().next().value;
        if (oldestKey) staticGzipCache.delete(oldestKey);
      }
      staticGzipCache.set(fullPath, { mtimeMs: stat.mtimeMs, buffer: gzipped });
      addBrotliCopy(fullPath, stat.mtimeMs, raw);
      res.setHeader('Content-Type', ct);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Cache-Control', cacheControl);
      res.send(gzipped);
    });
  } catch (_) {
    next();
  }
});

app.use(compression());

// Immutable caching middleware for version-fingerprinted assets (static only, Checklist N19)
app.use((req, res, next) => {
  if (!req.path.startsWith('/api') && req.query && req.query.v) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
  next();
});

// Backward compatibility route for legacy timetable service worker registrations
app.get('/tt-sw.js', (req, res) => {
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.resolve(__dirname, 'public/js/tt-sw.js'));
});

// Keeps the page files on the phone so pages open without network (public/js/muster-sw.js). Never touches /api.
app.get('/muster-sw.js', (req, res) => {
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.resolve(__dirname, 'public/js/muster-sw.js'));
});

// Local vendor libraries for client-side Excel (.xlsx) & PDF generation (offline-safe & 'self' CSP)
const VENDOR_ASSETS = {
  '/vendor/exceljs.min.js': path.join(__dirname, 'node_modules/exceljs/dist/exceljs.min.js'),
  '/vendor/pdfmake.min.js': path.join(__dirname, 'node_modules/pdfmake/build/pdfmake.min.js'),
  '/vendor/vfs_fonts.js': path.join(__dirname, 'node_modules/pdfmake/build/vfs_fonts.js'),
};
Object.entries(VENDOR_ASSETS).forEach(([routePath, filePath]) => {
  app.get(routePath, (req, res) => {
    res.setHeader('Cache-Control', cfg.NODE_ENV === 'production' ? 'public, max-age=604800' : 'public, max-age=3600');
    res.sendFile(filePath);
  });
});

app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
    if (filePath.endsWith('tt-sw.js')) {
      res.setHeader('Service-Worker-Allowed', '/');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
  },
  maxAge: cfg.NODE_ENV === 'production' ? '1d' : 3600000,
  etag: true,
  lastModified: true
}));

// A file or page asked for relative to a portal address (/admin/dept/css/x.css, /timetable/grid/a/index.html)
// is sent to its real address. Before /timetable, whose mount would otherwise answer it with the page.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const to = assetRedirect(req.path);
  return to ? res.redirect(301, to) : next();
});

const { writeIpCeilingLimiter } = require('./middleware/rateLimiter');

// Prevent authenticated API responses from being publicly cached (Checklist N19, M8)
function setNoStoreHeaders(req, res, next) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
}

// M7: Apply high IP ceiling pre-auth so campus NAT bursts aren't throttled; strict per-user writeRateLimiter runs inside authMiddleware
app.use('/api', writeIpCeilingLimiter, systemLockGuard, setNoStoreHeaders, require('./routes/index'));

// Forward direct /timetable API requests to index router with write limiter + no-store, or serve timetable shell for HTML navigation (P3-T9, SHR-9, M8)
app.use('/timetable', (req, res, next) => {
  if (req.accepts('html') && (req.method === 'GET' || req.method === 'HEAD') && !req.url.startsWith('/api') && !req.headers['x-requested-with']) {
    const cleanPath = String(req.url || '').split('?')[0];
    if (/^\/share(?:\/|$)/i.test(cleanPath)) {
      return serveStampedHtml(path.join(__dirname, 'public', 'timetable-share.html'), res, req);
    }
    return serveStampedHtml(path.join(__dirname, 'public', 'timetable.html'), res, req);
  }
  writeIpCeilingLimiter(req, res, (limitErr) => {
    if (limitErr) return next(limitErr);
    systemLockGuard(req, res, (lockErr) => {
      if (lockErr) return next(lockErr);
      setNoStoreHeaders(req, res, () => {
        req.url = '/timetable' + req.url;
        require('./routes/index')(req, res, next);
      });
    });
  });
});

// Helper to identify non-fatal transient Mongo/Mongoose network or buffering errors (B12)
function isTransientMongoError(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  return err.name === 'MongoServerSelectionError' ||
    err.name === 'MongoNetworkError' ||
    err.name === 'MongoNetworkTimeoutError' ||
    err.name === 'MongooseError' ||
    /buffering timed out|topology was destroyed|ECONNRESET|ETIMEDOUT/i.test(msg) ||
    err.code === 'ECONNRESET' ||
    err.code === 'ETIMEDOUT';
}

// Written down first (3 seconds at most), so the Sudo Admins are told after the restart
let stopping = false;
function stopAfterCrash(err) {
  if (stopping) return;
  stopping = true;
  require('./services/errorReports').crash(err).finally(() => process.exit(1));
}

// Process-level handling: log and exit on unhandled rejections / uncaught exceptions (except transient Mongo drops)
process.on('unhandledRejection', (reason) => {
  console.error('[Muster Unhandled Rejection]:', reason);
  if (isTransientMongoError(reason)) {
    return;
  }
  stopAfterCrash(reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Muster Uncaught Exception]:', err);
  if (isTransientMongoError(err)) {
    return;
  }
  stopAfterCrash(err);
});

// QR Attendance entry point (attendance page only; its address never changes)
app.get('/attendance', (req, res) => {
  serveStampedHtml(path.join(__dirname, 'public', 'attendance.html'), res, req);
});

// Portal pages by address (URL plan Task 2): /admin, /admin/dept/q7m4x2k, /hod/att/daily, /student/req/od ...
// The registry is public/js/shared/route.shared.js. Registered after /api, static files and /timetable.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const page = pageFor(req.path);
  if (!page) return next();
  return serveStampedHtml(path.join(__dirname, 'public', page), res, req);
});

// BUG-004: Branded 404 page for unknown non-API addresses
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (req.path.startsWith('/api/') || req.path.startsWith('/ws/')) return next();
  if (/\.(js|css|png|jpg|jpeg|svg|ico|webp|woff2?|json|map|txt)$/i.test(req.path)) {
    return res.status(404).type('text').send('Not Found');
  }
  const safePath = String(req.path || '/').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return res.status(404).type('html').send(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>Page not found · Muster</title>` +
    `<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;color:#0f172a;padding:24px}` +
    `.card{max-width:440px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:32px;text-align:center;box-shadow:0 10px 30px rgba(15,23,42,.06)}` +
    `.code{font-size:48px;font-weight:800;color:#1b4d3e;letter-spacing:-0.03em;margin:0}` +
    `h1{font-size:20px;margin:8px 0 8px}p{font-size:14px;color:#475569;margin:0 0 22px;line-height:1.5}` +
    `code{background:#f1f5f9;padding:2px 6px;border-radius:6px;font-size:12.5px}` +
    `.btn{display:inline-block;padding:10px 18px;border-radius:10px;background:#1b4d3e;color:#fff;text-decoration:none;font-weight:600;font-size:14px}</style>` +
    `</head><body><main class="card"><div class="code">404</div><h1>Address not found</h1>` +
    `<p>We could not find <code>${safePath}</code> in Muster.</p>` +
    `<a class="btn" href="/">Go to Sign In</a></main></body></html>`
  );
});

// Global Express error handler (N15, C5, S13, B11)
const errorHandler = require('./middleware/errorHandler');
app.use(errorHandler);

module.exports = app;
