/**
 * public/js/shared/ttAddress.shared.js
 * The page address follows the open class (plan task 1.7, rulebook SHR-9).
 * UMD module: runs in the browser (window.TTAddress) and on the server (require), like the other
 * ttXxx.shared.js files.
 *
 * Opening a class puts   ?tab=grid&env=dev&ws=<workspace name>&class=<class name>   in the address,
 * for example  ?tab=grid&env=dev&ws=legacy-drafts-computer-science-engineering&class=25-29-cse-d
 * so a copied link opens the same class and reads well.
 *
 * Names, not database ids: the address never holds an id (user decision; the plan said "ids only").
 * A name is a short lowercase word list ("25-29-cse-d"). Anything read back that is not one, and any
 * 24-character id, is ignored. The page looks the names up among the classes and workspaces the
 * signed-in user can see, and the server still decides access: a link opened by someone without
 * access gets the server's refusal, not the class.
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TTAddress = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NAME = /^[a-z0-9][a-z0-9-]{0,79}$/;
  const TRACK_ID = /^(?:TR-[A-Z0-9-]+|[A-Z]{2,5}-\d{2}-\d{6,})$/i;
  const OBJECT_ID = /^[0-9a-f]{24}$/i;
  const OBSOLETE = ['page', 'view'];
  const OWN = ['env', 'ws', 'class'];

  /** "25-29 CSE-D" -> "25-29-cse-d" */
  function slugify(text) {
    return String(text === null || text === undefined ? '' : text)
      .normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80)
      .replace(/-+$/, '');
  }

  // A usable name: a plain slug or track id, and never a database id.
  const isName = v => typeof v === 'string' && (NAME.test(v) || TRACK_ID.test(v)) && !OBJECT_ID.test(v);

  /**
   * Short readable workspace slug for URLs:
   *   "Legacy drafts – Computer Science Engineering" + { name: "Computer Science Engineering", code: "CSE" }
   *   -> "drafts-cse"
   */
  function workspaceSlug(wsName, deptOrList) {
    let s = slugify(wsName);
    if (!s) return '';
    s = s.replace(/^legacy-drafts-/, 'drafts-');
    const depts = Array.isArray(deptOrList) ? deptOrList : (deptOrList ? [deptOrList] : []);
    const candidates = depts
      .map(d => ({
        nameSlug: slugify(d && (d.name || d.deptName)),
        codeSlug: slugify(d && (d.code || d.threeLetterCode || d.deptCode))
      }))
      .filter(d => d.nameSlug && d.codeSlug && d.nameSlug !== d.codeSlug)
      .sort((a, b) => b.nameSlug.length - a.nameSlug.length);
    for (const d of candidates) {
      if (s === d.nameSlug) { s = d.codeSlug; break; }
      if (s.endsWith('-' + d.nameSlug)) { s = s.slice(0, -d.nameSlug.length) + d.codeSlug; break; }
      if (s.includes('-' + d.nameSlug + '-')) { s = s.replace('-' + d.nameSlug + '-', '-' + d.codeSlug + '-'); break; }
    }
    return s;
  }

  function envToParam(env) {
    if (env === 'production' || env === 'prod') return 'prod';
    if (env === 'development' || env === 'dev') return 'dev';
    return null;
  }

  function paramToEnv(v) {
    const s = String(v || '').toLowerCase();
    if (s === 'dev' || s === 'development') return 'development';
    if (s === 'prod' || s === 'production') return 'production';
    return null;
  }

  /**
   * The query string for the wanted address, starting from the current one.
   * @param {string} currentSearch  e.g. location.search
   * @param {{tab?: string, env?: string, wsName?: string, className?: string, departments?: Array, dept?: Object}} want  names, not ids
   * @returns {string} query string without the leading "?"
   */
  function buildSearch(currentSearch, want = {}) {
    const p = new URLSearchParams(currentSearch || '');
    OBSOLETE.forEach(k => p.delete(k));
    OWN.forEach(k => p.delete(k));
    if (want.tab) p.set('tab', String(want.tab));
    const activeTab = want.tab ? String(want.tab) : String(p.get('tab') || '');
    if (activeTab !== 'autogen') {
      p.delete('runId');
    }
    if (want.runId) {
      p.set('runId', String(want.runId));
    } else if (want.runId === '' || want.runId === null || want.runId === false || want.clearRunId) {
      p.delete('runId');
    }
    const cls = (want.classTrackId && TRACK_ID.test(String(want.classTrackId)))
      ? String(want.classTrackId).trim()
      : slugify(want.className);
    if (isName(cls)) {
      const env = envToParam(want.env);
      if (env) p.set('env', env);
      const deptCtx = want.departments || want.dept || (want.deptCode ? { name: want.deptName, code: want.deptCode } : null);
      const ws = (want.wsTrackId && TRACK_ID.test(String(want.wsTrackId)))
        ? String(want.wsTrackId).trim()
        : workspaceSlug(want.wsName, deptCtx);
      if (env === 'dev' && isName(ws)) p.set('ws', ws);
      p.set('class', cls);
    }
    return p.toString();
  }

  /** What a (possibly copied) address asks for. Values that are not plain names are dropped. */
  function parseSearch(search) {
    const p = new URLSearchParams(search || '');
    const cls = p.get('class');
    const ws = p.get('ws');
    const res = {
      tab: String(p.get('tab') || p.get('view') || '').toLowerCase().trim(),
      env: paramToEnv(p.get('env')),
      ws: isName(ws) ? ws : null,
      classSlug: isName(cls) ? cls : null
    };
    const runId = p.get('runId');
    if (runId) res.runId = String(runId).trim();
    return res;
  }

  /** True when two query strings hold the same parameters, whatever their order. */
  function sameSearch(a, b) {
    const norm = s => [...new URLSearchParams(s || '').entries()].map(([k, v]) => `${k}=${v}`).sort().join('&');
    return norm(a) === norm(b);
  }

  return { buildSearch, parseSearch, sameSearch, slugify, workspaceSlug, isName };
}));
