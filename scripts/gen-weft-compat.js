#!/usr/bin/env node
'use strict';
/**
 * scripts/gen-weft-compat.js
 *
 * Builds public/css/timetable.weft.compat.css: the "Weft" colours for every hard-coded Muster green
 * in the timetable stylesheets, without editing those stylesheets.
 *
 *   node scripts/gen-weft-compat.js            write the file
 *   node scripts/gen-weft-compat.js --check    exit 1 if the committed file is out of date (CI / pre-commit)
 *
 * How it works
 *   1. Reads the timetable CSS stack in load order and splits it into rules (media queries kept).
 *   2. For each declaration that hard-codes a Muster green (hex or rgb/rgba), it maps the colour to the Weft
 *      palette (see PALETTE below) and re-states that declaration on the SAME selector.
 *   3. The compat file loads last, so each restated declaration wins at equal specificity. A declaration is
 *      skipped when a later rule in the stack overrides the same property (so cascade order is preserved).
 *   4. Colours inside var(--x, #fallback) are ignored: the variable already carries the Weft value.
 *   5. Semantic greens (success ticks, "saved", Tailwind green-500..900) are deliberately NOT remapped.
 *
 * When a stylesheet migrates its literals to var(--gD) etc., the matching rule here simply stops being generated.
 * When nothing is left to generate, delete this script, the compat file and its <link>.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(process.argv.find(a => !a.startsWith('-') && a !== process.argv[0] && a !== process.argv[1]) || path.join(__dirname, '..'));
const CSS_DIR = path.join(ROOT, 'public', 'css');
const OUT = path.join(CSS_DIR, 'timetable.weft.compat.css');
const CHECK = process.argv.includes('--check');

// Load order matters: later files win at equal specificity. This is the order timetable.html links them.
const SOURCES = [
  'base.css',   // shared by every page: restated here, so only the timetable page (which links this file) changes
  'timetable.css', 'timetable.mobile.css', 'timetableScratchpad.css', 'ttViews.css',
  'timetableWorkload.css', 'timetableAutogen.css', 'sidebar.css'
];

// ── Palette ────────────────────────────────────────────────────────────────────────────────────────
// Exact mappings. Left: a Muster colour found in the CSS. Right: its Weft colour.
const PALETTE = {
  // the spec table
  '#1b5e20': '#1d1b3a', '#2e7d32': '#2a2755', '#388e3c': '#3b3770', '#4caf50': '#ff6b4a',
  '#a5d6a7': '#d3d0ee', '#e8f5e9': '#ecebf7', '#f4f7f4': '#f6f5fb', '#1a2e1a': '#1d1b3a',
  // same family, other shades seen in the stylesheets
  '#43a047': '#3b3770', '#66bb6a': '#8a87bf', '#c8e6c9': '#d3d0ee', '#f1f8e9': '#ecebf7',
  '#14241a': '#1d1b3a', '#14281c': '#1d1b3a', '#1a2b1f': '#1d1b3a', '#16281c': '#1d1b3a', '#0c3311': '#12102a',
  // muted text greens -> --tmu (and the dimmer --tdi)
  '#385a38': '#5c5a80', '#557555': '#5c5a80', '#5a7a5a': '#5c5a80', '#556f55': '#5c5a80', '#557055': '#5c5a80',
  '#55705a': '#5c5a80', '#5f7264': '#5c5a80', '#4b6b4b': '#6a688c', '#4b6b4f': '#6a688c', '#647569': '#6a688c'
};
// Any other brand-looking green is re-hued to Weft navy keeping its lightness (so contrast is preserved).
const WEFT_HUE = 245;
// Semantic greens: success ticks, "saved", Tailwind greens. Meaning is "ok", not "Muster", so they stay green.
const KEEP = new Set(['#16a34a', '#22c55e', '#4ade80', '#86efac', '#bbf7d0', '#dcfce7', '#f0fdf4', '#166534', '#15803d', '#14532d',
  '#16764e', '#047857', '#059669', '#10b981', '#34d399', '#6ee7b7', '#a7f3d0', '#d1fae5', '#ecfdf5', '#065f46', '#064e3b']);

// ── Colour helpers ─────────────────────────────────────────────────────────────────────────────────
const hex2 = n => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
function expandHex(h) { h = h.toLowerCase(); return h.length === 4 ? '#' + [...h.slice(1)].map(c => c + c).join('') : h; }
function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [((h * 60) + 360) % 360, s, l];
}
function hsl2rgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
const toHex = ([r, g, b]) => '#' + hex2(r) + hex2(g) + hex2(b);
// Brand-looking green: hue 70-136 below s=.60, or hue 136-175 below s=.50. Tailwind greens are more saturated.
function isBrandGreen(h, s) { return s > 0.04 && ((h >= 70 && h <= 136 && s <= 0.60) || (h > 136 && h <= 175 && s < 0.50)); }

/** Weft colour for a Muster colour given as [r,g,b], or null when it should stay as it is. */
function mapRgb(r, g, b) {
  const hex = toHex([r, g, b]);
  if (KEEP.has(hex)) return null;
  if (PALETTE[hex]) return hexToRgb(PALETTE[hex]);
  const [h, s, l] = rgb2hsl(r, g, b);
  if (!isBrandGreen(h, s)) return null;
  return hsl2rgb(WEFT_HUE, Math.min(0.40, Math.max(0.10, s * 0.9)), l);
}
function hexToRgb(h) { h = expandHex(h); return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); }

// ── Value rewriting ────────────────────────────────────────────────────────────────────────────────
const COLOUR = /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\(\s*\d+(?:\.\d+)?\s*[, ]\s*\d+(?:\.\d+)?\s*[, ]\s*\d+(?:\.\d+)?\s*(?:[,/]\s*[\d.]+%?\s*)?\)/g;

/**
 * Where is the colour at index `at`?  'url' inside url(...); a custom-property name when it is the fallback of
 * var(--name, #colour); otherwise null (a plain literal).
 */
function enclosing(value, at) {
  const stack = [];
  for (let i = 0; i < at; i++) {
    if (value[i] === '(') {
      let j = i - 1; while (j >= 0 && /[a-z-]/i.test(value[j])) j--;
      const fn = value.slice(j + 1, i).toLowerCase();
      const name = fn === 'var' ? (value.slice(i + 1).match(/^\s*(--[\w-]+)/) || [])[1] : null;
      stack.push({ fn, name });
    } else if (value[i] === ')') stack.pop();
  }
  if (stack.some(e => e.fn === 'url')) return 'url';
  const v = stack.filter(e => e.fn === 'var').pop();
  return v ? (v.name || 'var') : null;
}

function rewriteValue(value, defined) {
  let changed = false;
  const out = value.replace(COLOUR, (m, offset) => {
    const where = enclosing(value, offset);
    // var(--x, #colour): the fallback only paints when --x is undefined. If --x is defined, the token already carries Weft.
    if (where === 'url' || (where && (where === 'var' || defined.has(where)))) return m;
    if (m[0] === '#') {
      const full = m.length === 9 ? m.slice(0, 7) : expandHex(m);
      const alpha = m.length === 9 ? m.slice(7) : '';
      const [r, g, b] = hexToRgb(full);
      const to = mapRgb(r, g, b);
      if (!to) return m;
      changed = true;
      return toHex(to) + alpha;
    }
    const nums = m.match(/[\d.]+/g).map(Number);
    const to = mapRgb(nums[0], nums[1], nums[2]);
    if (!to) return m;
    changed = true;
    const alpha = nums.length > 3 ? (m.includes('/') ? ' / ' : ', ') + m.match(/[\d.]+%?(?=\s*\)$)/)[0] : '';
    return (alpha ? 'rgba(' : 'rgb(') + to.map(Math.round).join(', ') + alpha + ')';
  });
  return changed ? out : null;
}

// ── CSS parsing (comments, strings, nested at-rules) ───────────────────────────────────────────────
function stripComments(css) { return css.replace(/\/\*[\s\S]*?\*\//g, ''); }

function scanTo(css, i, stops) { // advance until one of `stops` at depth 0 (outside parens/strings)
  let depth = 0, q = null;
  for (; i < css.length; i++) {
    const c = css[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth <= 0 && stops.includes(c)) return i;
  }
  return -1;
}
function matchBrace(css, open) { // index of the } that closes the { at `open`
  let depth = 0, q = null;
  for (let i = open; i < css.length; i++) {
    const c = css[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}
function parseDecls(body) {
  const decls = []; let i = 0;
  while (i < body.length) {
    let end = scanTo(body, i, [';']); if (end < 0) end = body.length;
    const chunk = body.slice(i, end).trim(); i = end + 1;
    const colon = chunk.indexOf(':'); if (colon < 1) continue;
    let value = chunk.slice(colon + 1).trim(), important = false;
    if (/!\s*important$/i.test(value)) { important = true; value = value.replace(/!\s*important$/i, '').trim(); }
    decls.push({ prop: chunk.slice(0, colon).trim(), value: value.replace(/\s+/g, ' '), important });   // one-line values: output must not depend on the source's line endings
  }
  return decls;
}
function parse(css, ctx, out, file) {
  let i = 0;
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i++;
    if (i >= css.length) break;
    const stop = scanTo(css, i, ['{', ';']); if (stop < 0) break;
    const prelude = css.slice(i, stop).trim();
    if (css[stop] === ';') { i = stop + 1; continue; }            // @import / @charset
    const close = matchBrace(css, stop); if (close < 0) break;
    const body = css.slice(stop + 1, close);
    if (prelude[0] === '@') {
      if (/^@(media|supports|container|layer)\b/i.test(prelude)) parse(body, ctx.concat(prelude.replace(/\s+/g, ' ')), out, file);
      else if (/^@(-webkit-)?keyframes\b/i.test(prelude)) out.push({ kind: 'keyframes', prelude: prelude.replace(/\s+/g, ' '), body, ctx, file });
      // @font-face, @page, @property, @counter-style: nothing to recolour
    } else {
      if (body.includes('{')) throw new Error(`${file}: nested rule inside "${prelude.slice(0, 60)}" is not supported`);
      out.push({ kind: 'rule', selector: prelude.replace(/\s+/g, ' '), decls: parseDecls(body), ctx, file });
    }
    i = close + 1;
  }
}

// ── Generation ─────────────────────────────────────────────────────────────────────────────────────
// A later longhand beats an earlier shorthand's colour, so skip the shorthand in that case.
const RELATED = {
  'background': ['background-color'], 'border': ['border-color', 'border-left-color', 'border-right-color', 'border-top-color', 'border-bottom-color'],
  'border-left': ['border-left-color', 'border-color'], 'border-right': ['border-right-color', 'border-color'],
  'border-top': ['border-top-color', 'border-color'], 'border-bottom': ['border-bottom-color', 'border-color'],
  'border-color': ['border-left-color', 'border-right-color', 'border-top-color', 'border-bottom-color'], 'outline': ['outline-color']
};
const SKIP_CTX = /print/i; // leave printed timetables alone
const SKIP_SELECTOR = /#page-loader|\.three-body|\.signout/; // the old loader is replaced by public/css/ttLoader.css

function build() {
  const items = [];
  for (const f of SOURCES) parse(stripComments(fs.readFileSync(path.join(CSS_DIR, f), 'utf8')), [], items, f);
  const defined = new Set(['--gD', '--gK', '--gM', '--gB', '--gL', '--gLr', '--gLt', '--gP', '--td', '--tmu', '--tdi', '--br', '--brl', '--sh']);
  const tokens = path.join(CSS_DIR, 'timetable.tokens.css');
  const more = []; if (fs.existsSync(tokens)) parse(stripComments(fs.readFileSync(tokens, 'utf8')), [], more, 'timetable.tokens.css');
  for (const it of items.concat(more)) if (it.kind === 'rule') for (const d of it.decls) if (d.prop.startsWith('--')) defined.add(d.prop);

  // Where does each (context, selector, property, importance) occur last? That declaration wins the cascade.
  const last = new Map();
  items.forEach((it, idx) => {
    if (it.kind !== 'rule') return;
    it.decls.forEach(d => last.set(`${it.ctx.join('|')}§${it.selector}§${d.prop}§${d.important}`, idx));
  });

  const rules = [], stats = { rules: 0, decls: 0, skippedLater: 0, keyframes: 0 };
  items.forEach((it, idx) => {
    if (it.ctx.some(c => SKIP_CTX.test(c))) return;
    if (it.kind === 'keyframes') {
      const nb = rewriteValue(it.body, defined);
      if (nb) { rules.push({ ctx: it.ctx, text: `${it.prelude}{${nb.replace(/\s+/g, ' ').trim()}}` }); stats.keyframes++; }
      return;
    }
    if (SKIP_SELECTOR.test(it.selector)) return;
    const emit = [];
    for (const d of it.decls) {
      const nv = rewriteValue(d.value, defined);
      if (!nv) continue;
      const key = `${it.ctx.join('|')}§${it.selector}§${d.prop}§${d.important}`;
      const laterSame = last.get(key) !== idx;
      const laterRelated = (RELATED[d.prop] || []).some(rp => items.some((o, j) => j > idx && o.kind === 'rule' && o.selector === it.selector
        && o.ctx.join('|') === it.ctx.join('|') && o.decls.some(x => x.prop === rp)));
      if (laterSame || laterRelated) { stats.skippedLater++; continue; }
      emit.push(`${d.prop}:${nv}${d.important ? ' !important' : ''}`);
      stats.decls++;
    }
    if (emit.length) { rules.push({ ctx: it.ctx, text: `${it.selector}{${emit.join(';')}}` }); stats.rules++; }
  });
  return { rules, stats };
}


// ── Inline-style bridge ────────────────────────────────────────────────────────────────────────────
// timetable.page.js and a few modules write a handful of Muster greens straight into style="..." attributes
// (about 50 sites, e.g. style="color:#1b5e20"). Inline styles beat stylesheets, so they need !important here.
// Selectors match the exact "property:colour" form so border-color:#x is never mistaken for color:#x.
// SVG fill/stroke are left alone on purpose: the Muster logo keeps its brand green.
const BRIDGE_COLOURS = ['#1b5e20', '#2e7d32', '#388e3c', '#4caf50', '#66bb6a', '#a5d6a7', '#e8f5e9', '#f4f7f4', '#1a2e1a'];
function bridge() {
  const groups = new Map(); // "prop:value" -> [selectors]
  const add = (decl, sel) => { if (!groups.has(decl)) groups.set(decl, []); groups.get(decl).push(sel); };
  for (const x of BRIDGE_COLOURS) {
    const y = PALETTE[x];
    for (const sp of ['', ' ']) {
      add(`color:${y}`, `[style^="color:${sp}${x}" i]`);
      add(`color:${y}`, `[style*=";color:${sp}${x}" i]`);
      add(`color:${y}`, `[style*="; color:${sp}${x}" i]`);
      add(`background-color:${y}`, `[style*="background:${sp}${x}" i]`);
      add(`background-color:${y}`, `[style*="background-color:${sp}${x}" i]`);
      add(`border-color:${y}`, `[style*="border-color:${sp}${x}" i]`);
    }
    for (const side of ['', '-left', '-right', '-top', '-bottom']) {
      add(`border${side}-color:${y}`, `[style*="border${side}:"][style*="solid ${x}" i]`);
    }
  }
  const lines = [];
  for (const [decl, sels] of groups) lines.push(`${sels.join(',\n')}{${decl} !important}`);
  return lines.join('\n');
}

const { rules, stats } = build();
// Consecutive rules sharing an @media context are wrapped once, in source order.
let body = '';
{
  let openCtx = [], buf = [];
  const closeTo = n => { while (openCtx.length > n) { buf.push('}'); openCtx.pop(); } };
  for (const r of rules) {
    let k = 0; while (k < openCtx.length && k < r.ctx.length && openCtx[k] === r.ctx[k]) k++;
    closeTo(k);
    for (let j = k; j < r.ctx.length; j++) { buf.push(r.ctx[j] + '{'); openCtx.push(r.ctx[j]); }
    buf.push(r.text);
  }
  closeTo(0);
  body = buf.join('\n');
}

const header = `/* ══════════════════════════════════════════════════════════════════════════════════════════
 * GENERATED FILE. DO NOT EDIT BY HAND.   Run: node scripts/gen-weft-compat.js
 *
 * Weft colours for hard-coded Muster greens in the timetable stylesheets.
 * ${stats.rules} rules, ${stats.decls} declarations, ${stats.keyframes} keyframes, from: ${SOURCES.join(', ')}.
 * Loads LAST (after timetable.weft.css) so each line wins over the rule it restates.
 * Ends with an inline-style bridge for colours the page script writes into style="" attributes.
 * Delete this file when the source stylesheets use var(--gD) and friends instead of literals.
 * ══════════════════════════════════════════════════════════════════════════════════════════ */
`;
const bridgeCss = bridge();
const output = header + body + '\n\n/* ── Inline-style bridge (see gen-weft-compat.js) ── */\n' + bridgeCss + '\n';

if (CHECK) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : '';
  if (current !== output.replace(/\r\n/g, '\n')) { console.error('timetable.weft.compat.css is out of date. Run: node scripts/gen-weft-compat.js'); process.exit(1); }
  console.log('timetable.weft.compat.css is up to date.');
} else {
  fs.writeFileSync(OUT, output);
  console.log(`wrote ${path.relative(ROOT, OUT)}: ${stats.rules} rules, ${stats.decls} declarations, ${stats.keyframes} keyframes, ${stats.skippedLater} skipped (overridden later), ${(output.length / 1024).toFixed(1)} KB`);
}
module.exports = { mapRgb, rewriteValue, PALETTE };
