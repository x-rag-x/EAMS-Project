/**
 * public/js/shared/router.shared.js
 * Keeps the page address, the shown tab and the open popup in step (URL plan Task 6,
 * dev/plan/ongoing/url-routing/PLAN.md). Needs route.shared.js (MusterRoute) loaded first.
 * UMD: window.MusterRouter in the browser; require(...).create(env) in tests.
 *
 * A page calls, once its data is ready:
 *   MusterRouter.start({
 *     portal: 'admin',
 *     showTab(legacyTab, legacySub, parsed) { ... },          // the page's own tab ids ('depts', 'roles')
 *     popups: { 'm-edit-dept': { open(ref, popTab), close(), isDirty() }, ... }   // by element id
 *   });
 * and tells the router what the person does:
 *   MusterRouter.go({ legacyTab: 'students' })              // tab change: new history entry
 *   MusterRouter.popupOpened('m-edit-dept', deptId)         // record popups pass the record id
 *   MusterRouter.popupClosed('m-edit-dept')
 * modal.js calls popupOpened(id) / popupClosed(id) for every popup, so popups that need no record work
 * without page code. Popups the registry does not list (confirmations, password prompts) never touch the
 * address.
 *
 * Typed addresses: an old one (admin.html?tab=depts) is rewritten in place; an unknown part shows the
 * default tab with a short message; a record popup resolves its code through /api/links and opens only
 * if the page's open() succeeds (open() fetches first, so nothing half-filled is ever shown).
 * Back closes an open popup (asking first when it has unsaved changes), then returns to earlier tabs.
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./route.shared'));
  } else {
    // Bridge (URL plan): a page not yet wired to the router still reads its old address form, so turn
    // /manage/years into /manage?tab=years before the page scripts read it. Removed per page as it is wired.
    try {
      const portal = root.MusterRoute.portalOf(root.location.pathname);
      if (portal && !root.MusterRoute.PORTALS[portal].wired) {
        const to = root.MusterRoute.toLegacy(root.location.pathname, root.location.search);
        if (to) root.history.replaceState(root.history.state, '', to);
      }
    } catch (e) { /* the page reads the address as it is */ }
    root.MusterRouter = factory(root.MusterRoute).create(null);
  }
}(typeof self !== 'undefined' ? self : this, function (MusterRoute) {
  'use strict';

  const MSG_UNKNOWN = 'That address was not found, so the default view is shown.';
  const MSG_UNAVAILABLE = 'That item is not available. It may have been removed, or you may not have access to it.';
  const MSG_DISCARD = 'You have unsaved changes in this window. Discard them?';

  /** The browser environment (used when create() gets no env). */
  function browserEnv() {
    const w = window;
    return {
      location: w.location,
      history: w.history,
      addEventListener: (type, fn) => w.addEventListener(type, fn),
      confirm: (msg) => w.confirm(msg),
      notice: (msg) => {
        if (typeof w.showToast === 'function') w.dbToast(msg, 'warn');
        else if (typeof w.dbToast === 'function') w.dbToast(msg, 'warn');
      },
      resolveCode: (code) => w.apiCall('GET', '/links/' + encodeURIComponent(code)).then(res => res && res.data),
      createCode: (kind, ref) => w.apiCall('POST', '/links', { kind, ref }).then(res => res && res.data && res.data.code)
    };
  }

  function create(envIn) {
    let env = envIn;
    let opts = null;
    let current = null;          // parsed current address
    let openPop = null;          // { id, code, pushed }
    let fromAddress = null;      // element id being opened from the address (ignore the page's own report)
    let closingByUs = false;     // our history.back() after the page closed its popup
    let afterClosing = [];       // address changes asked for before that step back has landed
    let applying = false;        // showTab called by the router: page reports are not new history entries

    const E = () => env || (env = browserEnv());
    const here = () => E().location.pathname + E().location.search;
    const popupsOf = () => (opts && opts.popups) || {};
    const handlerFor = (entry) => entry && (popupsOf()[entry.id] || popupsOf()[entry.code]) || null;
    const registry = () => MusterRoute.PORTALS[opts.portal];
    const entryFor = (idOrCode) => {
      if (!opts || !idOrCode) return null;
      const P = registry();
      return P.popById[idOrCode] || P.pops[idOrCode] || null;
    };

    function notice(msg) { try { E().notice(msg); } catch (_) { /* no toast on this page */ } }

    function parts(extra) {
      return Object.assign({ portal: opts.portal, tab: current.tab, sub: current.sub, record: current.record,
        ws: current.ws, cls: current.cls, query: current.query }, extra || {});
    }

    function replace(url, state) {
      // compare with the hash too, so a leftover #fragment (an in-page #link) is cleared
      if (url && url !== here() + (E().location.hash || '')) E().history.replaceState(state || null, '', url);
      current = MusterRoute.parse(E().location.pathname, E().location.search);
    }

    function push(url, state) {
      if (!url || url === here()) return;
      E().history.pushState(state || null, '', url);
      current = MusterRoute.parse(E().location.pathname, E().location.search);
    }

    /** The address without the popup (and without its record when the record belongs to the popup). */
    function withoutPop(p) {
      const kind = p.popKind;
      return MusterRoute.build(Object.assign({}, p, { pop: null, popId: null, popTab: null, record: kind ? null : p.record }));
    }

    function showTab(p) {
      if (typeof opts.showTab !== 'function') return;
      applying = true;
      try { opts.showTab(p.legacyTab, p.legacySub, p); } finally { applying = false; }
    }

    function failOpen(p, entry) {
      notice(MSG_UNAVAILABLE);
      const h = handlerFor(entry);
      if (h && typeof h.close === 'function') { try { h.close(); } catch (_) { /* already closed */ } }
      if (openPop && openPop.id === entry.id) openPop = null;
      replace(withoutPop(p));
    }

    function openFromAddress(p) {
      const entry = entryFor(p.pop);
      const h = handlerFor(entry);
      if (!entry || !h || typeof h.open !== 'function') { replace(withoutPop(p)); return Promise.resolve(false); }
      if (entry.kind && !p.record) { notice(MSG_UNAVAILABLE); replace(withoutPop(p)); return Promise.resolve(false); }
      fromAddress = entry.id;
      openPop = { id: entry.id, code: entry.code, pushed: false };
      const link = entry.kind
        ? Promise.resolve().then(() => E().resolveCode(p.record)).then(l => {
          if (!l || l.kind !== entry.kind || !l.ref) throw new Error('kind mismatch');
          if (l.code && l.code !== p.record && current && current.record === p.record) {
            replace(MusterRoute.build(Object.assign({}, current, { record: l.code })), E().history.state);
          }
          return l.ref;
        })
        : Promise.resolve(null);
      return link
        .then(ref => h.open(ref, p.popTab))
        .then(ok => { if (ok === false) throw new Error('refused'); return true; })
        .catch(() => { failOpen(p, entry); return false; })
        .then(ok => { fromAddress = null; return ok; });
    }

    let confirmingDiscard = false;

    function finishPopState(p) {
      const before = current;
      current = p;
      const recordMoved = !p.pop && !(before && before.pop) && before && before.record !== p.record;
      if (!before || before.tab !== p.tab || before.sub !== p.sub || before.ws !== p.ws || before.cls !== p.cls || recordMoved) showTab(p);
      if (p.pop && (!openPop || openPop.code !== p.pop)) openFromAddress(p);
    }

    function onPopState() {
      const p = MusterRoute.parse(E().location.pathname, E().location.search);
      if (!p || !opts || p.portal !== opts.portal) return;
      if (closingByUs) {
        closingByUs = false;
        current = p;
        const waiting = afterClosing;
        afterClosing = [];
        waiting.forEach(run => run());
        return;
      }

      if (openPop && p.pop !== openPop.code) {
        const entry = entryFor(openPop.id);
        const h = handlerFor(entry);
        if (h && typeof h.isDirty === 'function' && h.isDirty()) {
          const restorePopupUrl = () => {
            E().history.pushState({ musterPop: openPop.code }, '', MusterRoute.build(Object.assign({}, current)));
            current = MusterRoute.parse(E().location.pathname, E().location.search);
          };
          if (confirmingDiscard) {
            restorePopupUrl();
            return;
          }
          const ans = E().confirm(MSG_DISCARD);
          if (ans && typeof ans.then === 'function') {
            // popup.js overrides window.confirm to return a Promise; hold URL until user decides
            confirmingDiscard = true;
            restorePopupUrl();
            ans.then(ok => {
              confirmingDiscard = false;
              if (!ok) return;
              openPop = null;
              if (h && typeof h.close === 'function') { try { h.close(); } catch (_) {} }
              E().history.replaceState({}, '', MusterRoute.build(Object.assign({}, p)));
              finishPopState(p);
            }).catch(() => { confirmingDiscard = false; });
            return;
          }
          if (!ans) {
            restorePopupUrl();
            return;
          }
        }
        openPop = null;
        if (h && typeof h.close === 'function') { try { h.close(); } catch (_) { /* page already closed it */ } }
      }

      finishPopState(p);
    }

    function start(o) {
      opts = o || {};
      if (!MusterRoute.PORTALS[opts.portal]) throw new Error('MusterRouter.start: unknown portal ' + opts.portal);
      const loc = E().location;
      const P = registry();
      const qs = new URLSearchParams(loc.search || '');
      const legacy = /\.html$/i.test(loc.pathname) || qs.has('tab') || qs.has('page') ||
        (P.legacy === 'hash' && String(loc.hash || '').replace(/^#\/?/, '') !== '');
      if (legacy) {
        const to = MusterRoute.fromLegacy(loc.pathname, loc.search, loc.hash);
        if (to) E().history.replaceState(null, '', to);
      }
      let p = MusterRoute.parse(E().location.pathname, E().location.search);
      if (!p || p.portal !== opts.portal) return null;
      const canonical = MusterRoute.build(p);
      if (canonical !== here() + (E().location.hash || '')) E().history.replaceState(null, '', canonical);
      if (p.unknown) notice(MSG_UNKNOWN);
      current = MusterRoute.parse(E().location.pathname, E().location.search);
      E().addEventListener('popstate', onPopState);
      const first = current;
      showTab(first);
      if (first.pop && current && current.tab === first.tab) openFromAddress(first);
      return first;
    }

    /** The page changed tab (or sub-tab). Adds a history entry unless the router itself is showing it. */
    function go(next, o) {
      if (!opts || !current) return;
      // A search result closes the search and opens a page at once: written now, the step back would undo it
      if (closingByUs && !applying) { afterClosing.push(() => go(next, o)); return; }
      const n = next || {};
      const url = MusterRoute.build(Object.assign({ portal: opts.portal, query: n.query || {} }, n));
      const target = MusterRoute.parse(url.split('?')[0], url.indexOf('?') === -1 ? '' : url.slice(url.indexOf('?')));
      // While the router shows an address, the page echoing that same tab (and sub-tab) changes nothing:
      // the address keeps its record and popup. A different tab or sub-tab means the page redirected.
      if (applying && target && target.tab === current.tab && (!target.sub || target.sub === current.sub) &&
          !target.record) return;
      // Only a change of tab is a new history entry; a sub-tab or record change within the tab replaces.
      if (o && o.push && !applying) push(url);
      else if (applying || openPop || (o && o.replace) || (target && target.tab === current.tab)) replace(url);
      else push(url);
    }

    /**
     * Page code that still builds an old-style URL (url.searchParams.set('tab', 'att')) hands it here instead of
     * history.replaceState: it is written in the new form. Accepts a URL object, a string or {pathname, search}.
     * A tab change adds a history entry unless { replace: true }.
     */
    function legacy(url, o) {
      if (!url) return;
      if (!opts || !current) {
        // router not started on this page (not wired yet): write the old-style address as before
        const s = typeof url === 'string' ? url : (url.pathname + (url.search || '') + (url.hash || ''));
        E().history.replaceState(null, '', s);
        return;
      }
      let pathname, search, hash;
      if (typeof url === 'string') {
        const u = new URL(url, 'http://local');
        pathname = u.pathname; search = u.search; hash = u.hash;
      } else {
        pathname = url.pathname; search = url.search || ''; hash = url.hash || '';
      }
      const to = MusterRoute.fromLegacy(pathname, search, hash);
      if (!to) return;
      const q = to.indexOf('?');
      const p = MusterRoute.parse(q === -1 ? to : to.slice(0, q), q === -1 ? '' : to.slice(q));
      if (!p || p.portal !== opts.portal) return;
      const parts = { tab: p.tab, sub: p.sub, ws: p.ws, cls: p.cls, query: p.query };
      if (o && o.replace) replace(MusterRoute.build(Object.assign({ portal: opts.portal }, parts)));
      else go(parts);
    }

    /** The page opened a popup. Record popups pass the record's id; a code is made for it. */
    function popupOpened(idOrCode, ref) {
      const entry = entryFor(idOrCode);
      if (!entry || !current) return Promise.resolve(null);
      if (fromAddress === entry.id) return Promise.resolve(null);
      const already = openPop && openPop.id === entry.id;
      if (entry.kind && (ref === undefined || ref === null || ref === '')) return Promise.resolve(null);
      if (!already) openPop = { id: entry.id, code: entry.code, pushed: true };
      const write = (code) => {
        if (!openPop || openPop.id !== entry.id) return null; // closed before the code arrived
        if (closingByUs) { afterClosing.push(() => write(code)); return null; }
        const url = MusterRoute.build(parts({ pop: entry.code, popTab: null, record: entry.kind ? code : (current.pop ? null : current.record) }));
        if (already) replace(url, E().history.state);
        else push(url, { musterPop: entry.code });
        return url;
      };
      // A popup without a record gets its address at once; a record popup once its code arrives.
      if (!entry.kind) return Promise.resolve(write(null));
      return Promise.resolve()
        .then(() => E().createCode(entry.kind, String(ref)))
        .then(code => (code ? write(code) : null))
        .catch(() => null);
    }

    /** The page closed a popup. Our own history entry is stepped back over; a typed one is replaced. */
    function popupClosed(idOrCode) {
      const entry = entryFor(idOrCode);
      if (!entry || !current) return;
      if (!openPop || openPop.id !== entry.id) {
        if (current.pop === entry.code) replace(withoutPop(current));
        return;
      }
      const state = E().history.state;
      const ours = openPop.pushed && state && state.musterPop === entry.code;
      openPop = null;
      if (ours && current.pop === entry.code) {
        closingByUs = true;
        E().history.back();
      } else if (current.pop === entry.code) {
        replace(withoutPop(current));
      }
    }

    /** The parsed current address (null before start). */
    function now() { return current; }

    // ── Helpers for page wiring files (<page>.routes.js) ─────────────────────────────────────────────
    // Wrap a page's global opener so the popup reports its record: wrapOpen('openDeptModal', 'm-edit-dept')
    // (record = first argument unless refOf(args) says otherwise). wrapClose / wrapAfter likewise.
    function wrapFn(name, after) {
      const w = typeof window !== 'undefined' ? window : null;
      const orig = w && w[name];
      if (typeof orig !== 'function' || orig._musterRouted) return false;
      const wrapped = function () {
        const out = orig.apply(this, arguments);
        try { after.apply(this, arguments); } catch (e) { /* the address only */ }
        return out;
      };
      wrapped._musterRouted = true;
      w[name] = wrapped;
      return true;
    }
    function wrapOpen(name, popupId, refOf) {
      return wrapFn(name, function () {
        const ref = refOf ? refOf(arguments) : arguments[0];
        if (ref !== undefined && ref !== null && ref !== '') popupOpened(popupId, String(ref));
        else popupOpened(popupId);
      });
    }
    function wrapClose(name, popupId) { return wrapFn(name, function () { popupClosed(popupId); }); }
    function wrapAfter(name, fn) { return wrapFn(name, fn); }

    /**
     * A page described by config instead of its own routes file (URL plan Task 7e-7g):
     *   { portal, nav: 'nav',                      the page's tab function (called with its own tab id)
     *     subs:   { exam: 'switchExamTab' },        sub-tab functions by the page's tab id
     *     open:   { 'admin-modal-bg': 'openAdminModal' },   typed-address openers (called with the record)
     *     record: { openExamModal: 'exam-modal-bg' },        openers that report their record (first argument)
     *     close:  { 'ug-edit-modal': 'closeUGEdit' } }       closers (default: closeModal / closeModalBg)
     * Returns { start }. Wrapping happens at start() and again on window load (scripts loaded later).
     */
    function simple(cfg, win) {
      const W = win || (typeof window !== 'undefined' ? window : {});
      const call = (name, args) => (typeof W[name] === 'function' ? W[name].apply(W, args || []) : undefined);
      function wrapAll() {
        Object.keys(cfg.record || {}).forEach(fn => wrapOpen(fn, cfg.record[fn]));
        Object.keys(cfg.subs || {}).forEach(tab => wrapAfter(cfg.subs[tab], function (sub) {
          if (current && current.legacyTab === tab && sub) go({ legacyTab: tab, legacySub: sub });
        }));
        Object.keys(cfg.close || {}).forEach(id => wrapClose(cfg.close[id], id));
        // report: the page's tab function never writes the address itself
        if (cfg.report && typeof cfg.nav === 'string') wrapAfter(cfg.nav, function (tab) { if (tab) go({ legacyTab: tab }); });
      }
      // A popup counts as opened only once its element is shown: openers that find no record (or no access)
      // simply do nothing, and the router then says "not available". { fn, retry: true } calls the opener
      // again while the page is still loading the list it reads from.
      function shown(id) {
        const D = W.document;
        if (!D || !D.getElementById) return true;
        const el = D.getElementById(id);
        if (!el) return false;
        if (el.classList.contains('open') || el.classList.contains('active') || el.classList.contains('show')) return true;
        const st = W.getComputedStyle ? W.getComputedStyle(el) : el.style;
        return st.display !== 'none' && st.visibility !== 'hidden' && (el.offsetWidth > 0 || el.offsetHeight > 0);
      }
      function openAndWait(id, spec, args) {
        const fn = typeof spec === 'string' ? spec : spec.fn;
        const retry = typeof spec === 'object' && spec.retry;
        call(fn, args);
        return new Promise(resolve => {
          let n = 0;
          const tickMs = 250;
          const poll = () => {
            if (shown(id)) return resolve(true);
            if (++n > 20) return resolve(false);
            if (retry && n % 2 === 0) call(fn, args);
            setTimeout(poll, tickMs);
          };
          poll();
        });
      }
      const popups = {};
      Object.keys(cfg.open || {}).forEach(id => {
        popups[id] = {
          open: function (ref, popTab) {
            return openAndWait(id, cfg.open[id], ref === null || ref === undefined ? [] : [ref, popTab]);
          },
          close: function () {
            if (cfg.close && cfg.close[id]) return call(cfg.close[id]);
            if (typeof W.closeModalBg === 'function') return W.closeModalBg(id);
            return call('closeModal', [id]);
          }
        };
      });
      function showTab(tab, sub) {
        if (typeof cfg.nav === 'function') cfg.nav(tab); else call(cfg.nav || 'nav', [tab]);
        if (sub && cfg.subs && cfg.subs[tab]) call(cfg.subs[tab], [sub]);
      }
      return {
        start: function () {
          wrapAll();
          if (W.addEventListener) W.addEventListener('load', wrapAll);
          const res = start({ portal: cfg.portal, showTab, popups });
          if (typeof cfg.setup === 'function') cfg.setup({ go, now });
          return res;
        }
      };
    }

    return { start, go, legacy, popupOpened, popupClosed, now, wrapOpen, wrapClose, wrapAfter, simple };
  }

  return { create };
}));
