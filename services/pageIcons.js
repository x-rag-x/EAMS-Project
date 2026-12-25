'use strict';

/**
 * services/pageIcons.js
 * public/js/core/icons.js holds every icon of the app (370 KB, 114 KB compressed). A phone on a poor network should
 * not download all of them to draw forty. This builds one icon file per page, with only the icons that page names.
 *
 * How the names are found: the page's html and every script it loads are read, and an icon is kept when its name
 * (or an alias of it) appears there in quotes. That keeps a few too many, never too few for names written out.
 * A name put together while the page runs can still be missing; the file then loads the full set once and redraws.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PUBLIC = path.join(__dirname, '..', 'public');
const SOURCE = path.join(PUBLIC, 'js', 'core', 'icons.js');
const PAGES = { student: 'student.html', teacher: 'teacher.html' };
const built = new Map();

function between(text, from, to) {
  const a = text.indexOf(from);
  const b = text.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`icons.js no longer contains ${from}`);
  return { start: a + from.length - 1, end: b + to.length - 1 };
}

function pageText(html) {
  const files = [...html.matchAll(/<script\b[^>]*\bsrc=["']\/([^"'?]+)/gi)].map(m => m[1])
    .filter(f => !f.startsWith('js/icons/') && !f.endsWith('core/icons.js'));
  return html + files.map(f => { try { return fs.readFileSync(path.join(PUBLIC, f), 'utf8'); } catch (_) { return ''; } }).join('\n');
}

/** Path numbers with 6 decimals on a 24 px grid: 3 are kept, which no screen can show the difference of. */
function shortNumbers(svg) {
  return svg.replace(/(-?)(\d*)\.(\d{4,})(?![\de])/g, (all, sign, whole, dec, at) => {
    const n = Math.abs(Number(`${whole || 0}.${dec}`)).toFixed(3).replace(/0+$/, '');
    const [w, d] = n.split('.');
    const next = svg[at + all.length];
    if (!d) return sign + w + (next === '.' ? '.0' : '');            // "1.99999.5" must stay two numbers
    return sign + (whole === '' && w === '0' ? '' : w) + '.' + d;       // "1.5.25": a leading dot starts a new number
  });
}

/** @returns {{text:string, gz:Buffer, br:Buffer, version:string, kept:number}|null} */
function build(page) {
  if (!Object.prototype.hasOwnProperty.call(PAGES, page)) return null;
  if (built.has(page)) return built.get(page);

  const src = fs.readFileSync(SOURCE, 'utf8').replace(/\r\n/g, '\n');
  const dict = between(src, 'var ICONS = {', '\n};');
  const icons = JSON.parse(src.slice(dict.start, dict.end));
  const aliasAt = between(src, 'var ALIASES = {', '\n  };');
  const aliases = [...src.slice(aliasAt.start, aliasAt.end).matchAll(/'([^']+)':\s*'([^']+)'/g)];

  const quoted = new Set([...pageText(fs.readFileSync(path.join(PUBLIC, PAGES[page]), 'utf8')).matchAll(/["'`]([a-z0-9][a-z0-9_-]{0,40})\\?["'`]/gi)].map(m => m[1].toLowerCase()));
  const deptAt = between(src, 'var DEPT_MAP = {', '\n  };');
  const keep = new Set(['help-circle', ...[...src.slice(deptAt.start, deptAt.end).matchAll(/:\s*'([^']+)'/g)].map(m => m[1])]);
  Object.keys(icons).forEach(n => { if (quoted.has(n)) keep.add(n); });
  aliases.forEach(([, alias, name]) => { if (quoted.has(alias)) keep.add(name); });

  const few = {};
  Object.keys(icons).forEach(n => { if (keep.has(n)) few[n] = { O: shortNumbers(icons[n].O || ''), F: shortNumbers(icons[n].F || '') }; });
  // An unknown name asks for the full file once; it redraws every icon when it arrives
  const text = src.slice(0, dict.start) + JSON.stringify(few) + src.slice(dict.end)
    .replace('  function resolveIconData(name) {', `  var fullAsked = false;
  function resolveIconData(name) {
    var found = findIconData(name);
    if (!found && name && !fullAsked && typeof document !== 'undefined') {
      fullAsked = true;
      fetch('/js/core/icons.js').then(function (r) { return r.text(); }).then(function (t) {
        t = t.slice(t.indexOf('var ICONS = {') + 12);
        var all = JSON.parse(t.slice(0, t.search(/\\r?\\n};/)) + '}');
        Object.keys(all).forEach(function (k) { ICONS[k] = all[k]; });
        document.querySelectorAll('re-icon').forEach(function (el) { if (el._render) el._render(); });
      }).catch(function () { fullAsked = false; });
    }
    return found;
  }
  function findIconData(name) {`);
  const file = {
    text,
    gz: zlib.gzipSync(text, { level: 9 }),
    br: zlib.brotliCompressSync(text),
    version: crypto.createHash('sha1').update(text).digest('hex').slice(0, 10),
    kept: Object.keys(few).length
  };
  built.set(page, file);
  return file;
}

module.exports = { build, shortNumbers, PAGES };
