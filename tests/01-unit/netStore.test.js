'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const NET_STORE_PATH = path.resolve(__dirname, '../../public/js/core/netStore.js');
const NET_STORE_CODE = fs.readFileSync(NET_STORE_PATH, 'utf8');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
    _map: map
  };
}

function makeFakeIndexedDB() {
  const stores = new Map();
  function ensureStore(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name);
  }
  function makeTx(storeNames) {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    const tx = {
      oncomplete: null,
      onerror: null,
      onabort: null,
      error: null,
      objectStore(name) {
        const map = ensureStore(names.includes(name) ? name : names[0]);
        function done(req, result) {
          req.result = result;
          queueMicrotask(() => {
            if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
            if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
          });
          return req;
        }
        return {
          put(val) { map.set(val.key, structuredClone(val)); return done({}, val.key); },
          get(k) { return done({}, map.has(k) ? structuredClone(map.get(k)) : undefined); },
          getAll() { return done({}, Array.from(map.values()).map((v) => structuredClone(v))); },
          delete(k) { map.delete(k); return done({}, undefined); },
          clear() { map.clear(); return done({}, undefined); }
        };
      }
    };
    return tx;
  }
  return {
    _stores: stores,
    open() {
      const req = {
        result: {
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore(n) { ensureStore(n); },
          transaction(names) { return makeTx(names); }
        },
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        error: null
      };
      queueMicrotask(() => {
        if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      });
      return req;
    }
  };
}

function makeFakeElement(tag) {
  const listeners = new Map();
  const children = [];
  const classSet = new Set();
  const attrs = new Map();
  const el = {
    tagName: String(tag || 'DIV').toUpperCase(),
    id: '',
    hidden: false,
    disabled: false,
    type: '',
    dataset: {},
    _text: '',
    style: {},
    children,
    classList: {
      add: (...c) => c.forEach((x) => classSet.add(x)),
      remove: (...c) => c.forEach((x) => classSet.delete(x)),
      contains: (c) => classSet.has(c),
      toggle(c, force) {
        if (force === undefined) {
          if (classSet.has(c)) { classSet.delete(c); return false; }
          classSet.add(c); return true;
        }
        if (force) classSet.add(c); else classSet.delete(c);
        return Boolean(force);
      }
    },
    get textContent() {
      if (children.length) return children.map((c) => c.textContent).join(' ');
      return el._text;
    },
    set textContent(v) {
      children.length = 0;
      el._text = String(v == null ? '' : v);
    },
    appendChild(child) {
      children.push(child);
      child.parentNode = el;
      if (child.id && el.ownerDoc) el.ownerDoc._byId.set(child.id, child);
      return child;
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) || null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (arr) listeners.set(type, arr.filter((x) => x !== fn));
    },
    dispatchEvent(evt) {
      const arr = listeners.get(evt.type) || [];
      arr.forEach((fn) => fn(evt));
      return true;
    },
    closest(sel) {
      const attrMatch = /^\[data-([a-z-]+)\]$/.exec(sel);
      if (attrMatch && el.dataset[attrMatch[1]] !== undefined) return el;
      return el.parentNode && el.parentNode.closest ? el.parentNode.closest(sel) : null;
    },
    querySelectorAll(sel) {
      const out = [];
      function walk(node) {
        for (const ch of node.children || []) {
          if (sel === 'button' && ch.tagName === 'BUTTON') out.push(ch);
          else if (/^\[data-net="([^"]+)"\]$/.test(sel)) {
            const want = RegExp.$1;
            if (ch.dataset && ch.dataset.net === want) out.push(ch);
          }
          walk(ch);
        }
      }
      walk(el);
      return out;
    },
    click() {
      const target = el;
      let cur = el;
      while (cur) {
        cur.dispatchEvent({ type: 'click', target });
        cur = cur.parentNode;
      }
    }
  };
  return el;
}

function createHarness(fetchImpl, options = {}) {
  const byId = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const events = [];
  const toasts = [];
  const activeIntervals = [];
  const activeTimeouts = [];
  let reloaded = 0;

  const doc = {
    readyState: 'complete',
    hidden: false,
    _byId: byId,
    documentElement: makeFakeElement('html'),
    head: makeFakeElement('head'),
    body: makeFakeElement('body'),
    createElement(tag) {
      const el = makeFakeElement(tag);
      el.ownerDoc = doc;
      return el;
    },
    getElementById(id) { return byId.get(id) || null; },
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (arr) docListeners.set(type, arr.filter((x) => x !== fn));
    },
    dispatchEvent(evt) {
      events.push({ type: evt.type, detail: evt.detail });
      const arr = docListeners.get(evt.type) || [];
      arr.forEach((fn) => fn(evt));
      return true;
    }
  };
  doc.head.ownerDoc = doc;
  doc.body.ownerDoc = doc;

  const nav = {
    onLine: options.onLine !== undefined ? options.onLine : true,
    connection: options.connection || null,
    locks: null
  };
  const sessionStorage = makeMemoryStorage(options.session || {
    eams_token: 'tok-123',
    eams_user: JSON.stringify({ trackId: 'TCH-01', role: 'teacher' })
  });
  const localStorage = makeMemoryStorage(options.local || {});
  const idb = makeFakeIndexedDB();

  const win = {
    location: {
      origin: 'https://muster.test',
      pathname: options.pathname || '/teacher',
      reload: () => { reloaded++; }
    },
    crypto: webcrypto,
    indexedDB: idb,
    sessionStorage,
    localStorage,
    navigator: nav,
    document: doc,
    fetch: fetchImpl,
    dbToast: (msg, type) => toasts.push({ msg, type }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (arr) winListeners.set(type, arr.filter((x) => x !== fn));
    },
    dispatchEvent(evt) {
      const arr = winListeners.get(evt.type) || [];
      arr.forEach((fn) => fn(evt));
      return true;
    }
  };

  class FakeCustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init && init.detail;
    }
  }

  const sandbox = {
    window: win,
    document: doc,
    navigator: nav,
    location: win.location,
    sessionStorage,
    localStorage,
    crypto: webcrypto,
    indexedDB: idb,
    URL,
    Headers,
    Response,
    AbortController,
    TextEncoder,
    TextDecoder,
    CustomEvent: FakeCustomEvent,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); activeTimeouts.push(t); return t; },
    clearTimeout,
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); activeIntervals.push(t); return t; },
    clearInterval,
    Date,
    Math,
    Promise,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Error,
    Uint8Array
  };

  vm.runInNewContext(NET_STORE_CODE, sandbox, { filename: 'netStore.js' });

  return {
    win,
    doc,
    nav,
    idb,
    sessionStorage,
    localStorage,
    events,
    toasts,
    getReloads: () => reloaded,
    getBar: () => doc.getElementById('muster-net'),
    emitWindow: (type) => win.dispatchEvent({ type }),
    emitDoc: (type) => doc.dispatchEvent({ type }),
    cleanup: () => {
      activeTimeouts.forEach(clearTimeout);
      activeIntervals.forEach(clearInterval);
    }
  };
}

function jsonRes(body, etag, status = 200) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (etag) headers.ETag = etag;
  return new Response(JSON.stringify(body), { status, headers });
}

describe('netStore.js (MusterNet) — cache, offline detection, and auto-reconnect', () => {
  it('encrypts cached responses, refuses PASSWORD_CHANGE_REQUIRED, and handles 304 revalidation', async () => {
    const calls = [];
    const h = createHarness(async (url, init) => {
      calls.push({ url, init });
      if (url === '/api/auth/access') {
        return jsonRes({ code: 'PASSWORD_CHANGE_REQUIRED', pwChangeToken: 'secret-tok' }, '"pw-1"');
      }
      if (url === '/api/settings/teacher-portal') {
        const inm = init && init.headers && new Headers(init.headers).get('If-None-Match');
        if (inm === '"tp-1"') return new Response(null, { status: 304 });
        return jsonRes({ ok: true, server: { today: '2026-12-25', nowMin: 1190, iso: '2026-12-25T14:20:00Z' } }, '"tp-1"');
      }
      return jsonRes({ ok: true }, '"x-1"');
    });

    try {
      const r1 = await h.win.fetch('/api/settings/teacher-portal');
      assert.equal(r1.status, 200);
      await r1.json();

      const rPw = await h.win.fetch('/api/auth/access');
      assert.equal(rPw.status, 200);
      await sleep(30);

      // Verify IndexedDB holds ciphertext (not plaintext) and excluded pwChangeToken
      const copies = h.idb._stores.get('copies');
      assert.equal(copies.size, 1);
      const savedRow = Array.from(copies.values())[0];
      assert.equal(savedRow.etag, '"tp-1"');
      assert.equal(typeof savedRow.data, 'object');
      assert.equal(Buffer.from(savedRow.data).toString('utf8').includes('2026-12-25'), false);

      // Second fetch sends If-None-Match + Cache-Control: max-age=0 + cache: 'no-store' and gets 304
      const r2 = await h.win.fetch('/api/settings/teacher-portal');
      assert.equal(r2.status, 200);
      const body2 = await r2.json();
      assert.equal(body2.server.nowMin, 1190);
      const secondHeaders = new Headers(calls[calls.length - 1].init.headers);
      assert.equal(secondHeaders.get('If-None-Match'), '"tp-1"');
      assert.equal(secondHeaders.get('Cache-Control'), 'max-age=0');
      assert.equal(calls[calls.length - 1].init.cache, 'no-store');
    } finally {
      h.cleanup();
    }
  });

  it('rejects captive-portal responses and only clears offline after real HEAD /healthz 200 JSON', async () => {
    let mode = 'offline';
    const h = createHarness(async (url, init) => {
      if (String(url).startsWith('/healthz')) {
        assert.equal(init.method, 'HEAD');
        assert.equal(init.cache, 'no-store');
        assert.equal(init.redirect, 'manual');
        if (mode === 'offline') throw new TypeError('Failed to fetch');
        if (mode === 'captive-html') return new Response('<html>Login</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
        if (mode === 'captive-redirect') {
          return { status: 0, type: 'opaqueredirect', redirected: false, headers: new Headers() };
        }
        return new Response(null, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      }
      if (url === '/api/settings/teacher-portal') {
        if (mode !== 'online') throw new TypeError('Failed to fetch');
        const inm = init && init.headers && new Headers(init.headers).get('If-None-Match');
        if (inm === '"v1"') return new Response(null, { status: 304 });
        return jsonRes({ ok: true, server: { today: '2026-12-25', nowMin: 1190, iso: '2026-12-25T14:20:00Z' } }, '"v1"');
      }
      return jsonRes({ ok: true }, '"ok"');
    });

    try {
      // Seed cache while online
      mode = 'online';
      await (await h.win.fetch('/api/settings/teacher-portal')).json();
      await sleep(30);

      // Drop network and fetch -> serves saved copy + shows "No network." + Retry now button
      mode = 'offline';
      const fallback = await h.win.fetch('/api/settings/teacher-portal');
      assert.equal(fallback.status, 200);
      assert.ok(fallback.headers.get('X-Muster-Saved'));
      assert.equal(h.win.MusterNet.getState().offline, true);
      assert.match(h.getBar().textContent, /No network\./);
      assert.match(h.getBar().textContent, /Retry now/);

      // Browser fires false-positive `online` event during captive portal HTML
      mode = 'captive-html';
      h.emitWindow('online');
      await sleep(30);
      assert.equal(h.win.MusterNet.getState().offline, true, 'must stay offline on captive portal HTML');

      // Browser fires `online` during 302 opaqueredirect
      mode = 'captive-redirect';
      await h.win.MusterNet.probeNow();
      assert.equal(h.win.MusterNet.getState().offline, true, 'must stay offline on captive portal redirect');

      // Now real server comes back -> auto-reconnect clears stale entry and shows recovered banner
      mode = 'online';
      await h.win.MusterNet.probeNow();
      await sleep(40);
      assert.equal(h.win.MusterNet.getState().offline, false);
      assert.equal(h.win.MusterNet.getState().staleCount, 0);
      assert.equal(h.win.MusterNet.getState().conn, 'recovered');
      assert.match(h.getBar().textContent, /Back online\. Up to date\./);
    } finally {
      h.cleanup();
    }
  });

  it('clears stale banner when revalidation only differs in volatile iso/epoch fields', async () => {
    let phase = 'seed';
    const h = createHarness(async (url) => {
      if (String(url).startsWith('/healthz')) {
        return new Response(null, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/student/dashboard') {
        if (phase === 'seed') return jsonRes({ ok: true, data: { now: { iso: '2026-12-25T14:20:01Z', epoch: 1001, nowMin: 1190 }, blocks: [] } }, '"d1"');
        if (phase === 'offline') throw new TypeError('Failed to fetch');
        return jsonRes({ ok: true, data: { now: { iso: '2026-12-25T14:20:45Z', epoch: 1045, nowMin: 1190 }, blocks: [] } }, '"d2"');
      }
      return jsonRes({ ok: true }, '"x"');
    }, { pathname: '/student', session: { eams_token: 'st-1', eams_user: JSON.stringify({ trackId: 'STU-1', role: 'student' }) } });

    try {
      await (await h.win.fetch('/api/student/dashboard')).json();
      await sleep(30);

      phase = 'offline';
      await h.win.fetch('/api/student/dashboard');
      assert.equal(h.win.MusterNet.getState().staleCount, 1);

      phase = 'back';
      await h.win.MusterNet.probeNow();
      await sleep(40);
      assert.equal(h.win.MusterNet.getState().staleCount, 0, 'volatile iso/epoch change must not keep banner stuck');
      assert.equal(h.win.MusterNet.getState().offline, false);
    } finally {
      h.cleanup();
    }
  });

  it('emits muster:fresh-data on changed recovery data, supports claim() and Dismiss', async () => {
    let phase = 'seed';
    const h = createHarness(async (url) => {
      if (String(url).startsWith('/healthz')) {
        return new Response(null, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/student/dashboard') {
        if (phase === 'seed') return jsonRes({ ok: true, data: { now: { nowMin: 1190 }, blocks: [{ id: 'b1', status: 'upcoming' }] } }, '"d1"');
        if (phase === 'offline') throw new TypeError('Failed to fetch');
        return jsonRes({ ok: true, data: { now: { nowMin: 1195 }, blocks: [{ id: 'b1', status: 'live' }] } }, '"d2"');
      }
      return jsonRes({ ok: true }, '"x"');
    }, { pathname: '/student', session: { eams_token: 'st-1', eams_user: JSON.stringify({ trackId: 'STU-1', role: 'student' }) } });

    try {
      await (await h.win.fetch('/api/student/dashboard')).json();
      await sleep(30);

      phase = 'offline';
      await h.win.fetch('/api/student/dashboard');

      phase = 'back';
      let sawClaim = false;
      h.doc.addEventListener('muster:fresh-data', (e) => {
        if (e.detail && e.detail.manual && typeof e.detail.claim === 'function') {
          sawClaim = true;
          e.detail.claim();
        }
      });

      await h.win.MusterNet.probeNow();
      await sleep(40);
      assert.equal(h.events.some((e) => e.type === 'muster:fresh-data'), true);
      assert.match(h.getBar().textContent, /Newer data is ready/);

      // Clicking Refresh with a claim() listener must NOT force a full page reload
      const refreshBtn = h.getBar().querySelectorAll('[data-net="reload"]')[0];
      assert.ok(refreshBtn);
      refreshBtn.click();
      assert.equal(sawClaim, true);
      assert.equal(h.getReloads(), 0);

      // Clicking Dismiss clears the banner
      const dismissBtn = h.getBar().querySelectorAll('[data-net="dismiss"]')[0];
      assert.ok(dismissBtn);
      dismissBtn.click();
      assert.equal(h.win.MusterNet.getState().staleCount, 0);
      assert.equal(h.getBar().hidden, true);
    } finally {
      h.cleanup();
    }
  });

  it('decouples caller AbortSignal so aborting caller A never breaks caller B or marks offline', async () => {
    let resolveNet;
    const h = createHarness((url) => {
      if (url === '/api/classes') {
        return new Promise((resolve) => { resolveNet = resolve; });
      }
      return Promise.resolve(jsonRes({ ok: true }, '"x"'));
    });

    try {
      const acA = new AbortController();
      const acB = new AbortController();
      const pA = h.win.fetch('/api/classes', { signal: acA.signal });
      const pB = h.win.fetch('/api/classes', { signal: acB.signal });
      await sleep(20);

      acA.abort();
      await assert.rejects(() => pA, { name: 'AbortError' });
      assert.equal(h.win.MusterNet.getState().offline, false);

      resolveNet(jsonRes({ ok: true, data: ['CSE-A'] }, '"c1"'));
      const resB = await pB;
      assert.equal(resB.status, 200);
      assert.deepEqual(await resB.json(), { ok: true, data: ['CSE-A'] });
      assert.equal(h.win.MusterNet.getState().offline, false);
    } finally {
      h.cleanup();
    }
  });

  it('ignores fetch errors while unloading via pagehide', async () => {
    const h = createHarness(async () => { throw new TypeError('Failed to fetch'); });
    try {
      h.emitWindow('pagehide');
      await assert.rejects(() => h.win.fetch('/api/classes'));
      assert.equal(h.win.MusterNet.getState().offline, false);
      h.emitWindow('pageshow');
    } finally {
      h.cleanup();
    }
  });

  it('auto-reconnects via its own backoff timer without manual probeNow()', async () => {
    let probeCount = 0;
    let online = false;
    const h = createHarness(async (url) => {
      if (String(url).startsWith('/healthz')) {
        probeCount++;
        if (probeCount >= 1 && online) {
          return new Response(null, { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        throw new TypeError('Failed to fetch');
      }
      if (!online) throw new TypeError('Failed to fetch');
      return jsonRes({ ok: true, data: ['ok'] }, '"a1"');
    });

    try {
      await assert.rejects(() => h.win.fetch('/api/classes'));
      assert.equal(h.win.MusterNet.getState().offline, true);
      assert.ok(h.win.MusterNet.getState().nextProbeAt > Date.now(), 'must schedule backoff probe');

      // Flip server back up and wait for automatic backoff timer (1.5s–2.5s) to fire on its own
      online = true;
      const probeDeadline = Date.now() + 4500;
      while (Date.now() < probeDeadline && (probeCount < 1 || h.win.MusterNet.getState().offline)) {
        await sleep(50);
      }
      assert.ok(probeCount >= 1, 'auto-reconnect probe must fire automatically');
      assert.equal(h.win.MusterNet.getState().offline, false, 'must recover automatically');
      assert.equal(h.events.some((e) => e.type === 'muster:reconnected'), true);
    } finally {
      h.cleanup();
    }
  });

  it('transitions degraded -> offline when delayed fetch after fallback fails with 502', async () => {
    let callNum = 0;
    const h = createHarness(async (url) => {
      if (String(url).startsWith('/healthz')) throw new TypeError('Failed to fetch');
      if (url === '/api/classes') {
        callNum++;
        if (callNum === 1) return jsonRes({ ok: true, data: ['CSE-A'] }, '"c1"');
        return new Promise((resolve) => {
          setTimeout(() => resolve(new Response('Bad Gateway', { status: 502 })), 6200);
        });
      }
      return jsonRes({ ok: true }, '"x"');
    });

    try {
      await (await h.win.fetch('/api/classes')).json();
      await sleep(30);
      const fallback = await h.win.fetch('/api/classes');
      assert.ok(fallback.headers.get('X-Muster-Saved'));
      assert.equal(h.win.MusterNet.getState().conn, 'degraded');

      const offlineDeadline = Date.now() + 2000;
      while (Date.now() < offlineDeadline && !h.win.MusterNet.getState().offline) {
        await sleep(50);
      }
      assert.equal(h.win.MusterNet.getState().offline, true, 'delayed 502 after fallback must switch to offline and probe');
    } finally {
      h.cleanup();
    }
  });

  it('handles outbox 401 notice, 429 Retry-After backoff, and successful flush with X-Portal', async () => {
    let postStatus = 401;
    let seenPortal = '';
    const h = createHarness(async (url, init) => {
      if (String(url).startsWith('/healthz')) {
        return new Response(null, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/attendance' && init && init.method === 'POST') {
        seenPortal = new Headers(init.headers).get('X-Portal') || '';
        if (postStatus === 401) return jsonRes({ error: 'Expired' }, null, 401);
        if (postStatus === 429) {
          return new Response(JSON.stringify({ error: 'Slow down' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '10' }
          });
        }
        return jsonRes({ ok: true }, null, 200);
      }
      return jsonRes({ ok: true }, '"x"');
    });

    try {
      await h.win.MusterNet.queue({ key: 'att|c1|2026-12-25|1', path: '/api/attendance', body: { records: [] }, label: 'CSE-A, P1' });
      await h.win.MusterNet.sendAll();
      await sleep(25);
      assert.equal(seenPortal, 'teacher');
      assert.match(h.getBar().textContent, /Sign in again to send/);

      postStatus = 429;
      await h.win.MusterNet.sendAll();
      await sleep(25);
      assert.equal(h.win.MusterNet.waiting().length, 1);

      postStatus = 200;
      await h.win.MusterNet.sendAll();
      await sleep(30);
      assert.equal(h.win.MusterNet.waiting().length, 0);
      assert.equal(h.events.some((e) => e.type === 'muster:sent'), true);
      assert.equal(h.toasts.some((t) => /Sent: CSE-A, P1/.test(t.msg)), true);
    } finally {
      h.cleanup();
    }
  });
});

describe('GET/HEAD /healthz & conditional 304 Express contract', () => {
  it('returns 200 application/json with no-store for HEAD /healthz and 304 for If-None-Match + max-age=0', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      const request = require('supertest');
      const express = require('express');
      const app = require('../../app');
      const res = await request(app).head('/healthz');
      assert.equal(res.status, 200);
      assert.match(res.headers['content-type'] || '', /application\/json/i);
      assert.equal(res.headers['cache-control'], 'no-store');

      // Verify Express honours If-None-Match + Cache-Control: max-age=0 even when response sets Cache-Control: no-store
      const mini = express();
      mini.get('/check', (req, res2) => {
        res2.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res2.json({ ok: true, data: [1, 2, 3] });
      });
      const r1 = await request(mini).get('/check');
      assert.equal(r1.status, 200);
      assert.ok(r1.headers.etag);
      const r2 = await request(mini).get('/check').set('If-None-Match', r1.headers.etag).set('Cache-Control', 'max-age=0');
      assert.equal(r2.status, 304, 'Express must return 304 for If-None-Match + max-age=0 even with response no-store');
    } finally {
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
    }
  });
});
