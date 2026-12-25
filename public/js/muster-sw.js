'use strict';

/**
 * public/js/muster-sw.js, served at /muster-sw.js (app.js) so it may look after the whole site.
 * Keeps the files of three pages on the device, so they open on a very poor network or none (v3.11 plan 7):
 * the attendance page, the student page and the teacher page.
 *
 * It only ever keeps page shells, scripts, styles and pictures. These hold no personal data. Answers from /api are
 * never touched here: what may be kept of those, and for whom, is decided in public/js/core/netStore.js.
 */
const CACHE = 'muster-files-1';
const PAGE_WAIT_MS = 4000;                          // a page that takes longer than this opens from the kept copy
const FILE = /^\/(?:js|css|img|assets|fonts)\/.+\.(?:js|css|svg|png|webp|jpg|woff2)$/i;

/** The kept page an address belongs to, or null when the page is not one we keep. */
function shellOf(pathname) {
  if (pathname === '/attendance' || pathname === '/attendance.html') return '/attendance';
  const m = /^\/(student|teacher)(?:\/|\.html$|$)/.exec(pathname);
  return m ? '/' + m[1] : null;
}

/** Keeps a file and drops its older versions (same path, other ?v=). */
async function keep(cache, request, response) {
  const url = new URL(request.url || request, self.location.origin);
  await cache.put(url.href, response);
  const olds = await cache.keys(url.origin + url.pathname, { ignoreSearch: true });
  await Promise.all(olds.filter(r => r.url !== url.href).map(r => cache.delete(r)));
}

/** The attendance page is fetched once in advance: about 15 KB, and the class room is where the network fails. */
async function keepAttendancePage() {
  const cache = await caches.open(CACHE);
  const page = await fetch('/attendance', { credentials: 'same-origin' });
  if (!page.ok || page.redirected) return;
  const html = await page.clone().text();
  await cache.put('/attendance', page);
  const files = [...html.matchAll(/(?:src|href)="(\/(?:js|css|img)\/[^"]+)"/g)].map(m => m[1]).concat('/js/shared/qrTiny.shared.js');
  await Promise.all(files.map(f => fetch(f).then(r => (r.ok ? cache.put(f, r) : null)).catch(() => null)));
}

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(keepAttendancePage().catch(() => {}));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n.startsWith('muster-files-') && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

/**
 * The first visit loads its files before this worker runs. The page then sends their addresses, and they are taken from the
 * browser's own cache ("force-cache"), so nothing is downloaded twice.
 */
self.addEventListener('message', event => {
  const d = event.data || {};
  if (d.type !== 'keep' || !event.source) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const page = shellOf(String(d.page || ''));
    const list = (Array.isArray(d.files) ? d.files : []).slice(0, 250).map(f => new URL(f, self.location.origin)).filter(u => u.origin === self.location.origin && FILE.test(u.pathname));
    if (page && !await cache.match(page)) await fetch(String(d.page), { cache: 'force-cache', credentials: 'same-origin' }).then(r => (r.ok && !r.redirected ? cache.put(page, r) : null)).catch(() => null);
    for (const u of list) {
      if (await cache.match(u.href)) continue;
      await fetch(u.href, { cache: 'force-cache' }).then(r => (r.ok ? keep(cache, u.href, r) : null)).catch(() => null);
    }
  })());
});

/** The server's page when it answers in time; it may also be a redirect (sign-in, maintenance), which always wins. */
async function openPage(event, shell) {
  const cache = await caches.open(CACHE);
  const net = fetch(event.request).then(res => {
    if (res.ok && res.type === 'basic' && !res.redirected) event.waitUntil(cache.put(shell, res.clone()));
    return res;
  });
  net.catch(() => {});
  const kept = await cache.match(shell);
  if (!kept) return net;
  const slow = new Promise(resolve => setTimeout(() => resolve(null), PAGE_WAIT_MS));
  try {
    const res = await Promise.race([net, slow]);
    return res && res.status < 502 ? res : kept;
  } catch (_) { return kept; }
}

/** A file with ?v= never changes, so the kept copy is used at once. Others are asked for, and the copy is the spare. */
async function openFile(event, url) {
  const cache = await caches.open(CACHE);
  const exact = await cache.match(url.href);
  if (exact && url.searchParams.has('v')) return exact;
  try {
    const res = await fetch(event.request);
    if (res.ok && res.type === 'basic') event.waitUntil(keep(cache, event.request, res.clone()));
    if (res.status === 502 || res.status === 504) {
      const any = exact || await cache.match(url.origin + url.pathname, { ignoreSearch: true });
      if (any) return any;
    }
    return res;
  } catch (e) {
    const any = exact || await cache.match(url.origin + url.pathname, { ignoreSearch: true });
    if (any) return any;
    throw e;
  }
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {
    const shell = shellOf(url.pathname);
    if (shell) event.respondWith(openPage(event, shell));
    return;
  }
  if (FILE.test(url.pathname)) event.respondWith(openFile(event, url));
});
