'use strict';

// public/js/shared/router.shared.js: a page opened in the same moment a popup closes keeps its address.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../../public/js/shared/router.shared');

/** A window whose history.back() lands later, as in a real browser. */
function fakeWindow(startUrl) {
  const entries = [{ url: startUrl, state: null }];
  const listeners = [];
  const location = {};
  let at = 0;
  const show = () => { const u = new URL(entries[at].url, 'http://x'); Object.assign(location, { pathname: u.pathname, search: u.search, hash: u.hash }); };
  show();
  return {
    location,
    history: {
      get state() { return entries[at].state; },
      pushState(state, _t, url) { entries.splice(++at, Infinity, { url, state }); show(); },
      replaceState(state, _t, url) { entries[at] = { url, state }; show(); },
      back() { setTimeout(() => { at--; show(); listeners.forEach(fn => fn({ state: entries[at].state })); }, 5); }
    },
    addEventListener(type, fn) { if (type === 'popstate') listeners.push(fn); },
    confirm: () => true, notice() {}, resolveCode: async () => null, createCode: async () => null,
    get url() { return location.pathname + location.search; },
    get urls() { return entries.map(e => e.url); }
  };
}
const later = () => new Promise(r => setTimeout(r, 20));

function open() {
  const win = fakeWindow('/controller/live');
  const router = create(win);
  router.start({ portal: 'controller', showTab() {}, popups: { 'm-global-search': { open: () => true, close() {} } } });
  router.popupOpened('m-global-search');
  assert.match(win.url, /\?pop=/);
  return { win, router };
}

test('a search result that opens a page leaves that page in the address', async () => {
  const { win, router } = open();
  router.popupClosed('m-global-search');
  router.go({ tab: 'inbox' }, { push: true });
  await later();
  assert.equal(win.url, '/controller/inbox');
  assert.equal(router.now().tab, 'inbox');
  assert.deepEqual(win.urls, ['/controller/live', '/controller/inbox'], 'Back returns to the page before the search');
});

test('closing the popup alone returns to the page address', async () => {
  const { win, router } = open();
  router.popupClosed('m-global-search');
  await later();
  assert.equal(win.url, '/controller/live');
});
