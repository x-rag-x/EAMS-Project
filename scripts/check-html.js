'use strict';

/**
 * scripts/check-html.js  (npm run check:html)
 * 1. Every page in public/ has its tags closed in the right order, and no <div> sits inside a <button>.
 * 2. Pages with the strict security rule (script-src-attr 'none') have no inline handlers, and neither has the HTML
 *    that their scripts build. The browser ignores such a handler, so the button would do nothing.
 */

const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const STRICT_PAGES = ['student.html', 'attendance.html', 'selector.html'];

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
// HTML lets the end tag of these be left out
const OPTIONAL_END = new Set(['li', 'dt', 'dd', 'p', 'option', 'optgroup', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'colgroup']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);
const TAG = /<!--[\s\S]*?-->|<!doctype[^>]*>|<(\/?)([a-zA-Z][\w:-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;

/** Returns a list of { line, message }. */
function checkMarkup(html) {
  const problems = [];
  const stack = [];
  const lineAt = (i) => html.slice(0, i).split('\n').length;
  const seen = new Set();
  TAG.lastIndex = 0;
  let m;
  while ((m = TAG.exec(html))) {
    const [, closing, rawName, attrs] = m;
    if (!rawName) continue;
    const name = rawName.toLowerCase();
    const line = lineAt(m.index);
    if (!closing) {
      seen.add(name);
      if (VOID.has(name)) continue;
      if (name === 'div' && stack.some(t => t.name === 'button')) problems.push({ line, message: '<div> inside a <button>: use <span>' });
      if (/\/\s*$/.test(attrs)) continue; // <path ... />
      if (RAW.has(name)) {
        const end = html.toLowerCase().indexOf(`</${name}`, TAG.lastIndex);
        if (end < 0) { problems.push({ line, message: `<${name}> is never closed` }); break; }
        TAG.lastIndex = html.indexOf('>', end) + 1;
        continue;
      }
      stack.push({ name, line });
      continue;
    }
    let at = stack.length - 1;
    while (at >= 0 && stack[at].name !== name && OPTIONAL_END.has(stack[at].name)) at -= 1;
    if (at >= 0 && stack[at].name === name) { stack.length = at; continue; }
    const open = stack.map(t => t.name).lastIndexOf(name);
    if (open < 0) {
      problems.push({ line, message: `</${name}> closes nothing` });
    } else {
      stack.slice(open + 1).filter(t => !OPTIONAL_END.has(t.name))
        .forEach(t => problems.push({ line: t.line, message: `<${t.name}> is still open at </${name}> on line ${line}` }));
      stack.length = open;
    }
  }
  stack.filter(t => !OPTIONAL_END.has(t.name)).forEach(t => problems.push({ line: t.line, message: `<${t.name}> is never closed` }));
  for (const name of ['html', 'body']) if (!seen.has(name)) problems.push({ line: 1, message: `<${name}> is missing` });
  return problems;
}

// onclick="..." in HTML, or onclick=" / onclick=\" / onclick=' inside a script that builds HTML
const HANDLER = /[\s"'](on(?:click|change|input|submit|keydown|keyup|keypress|focus|blur|load|error|mouse\w+|pointer\w+|touch\w+|drag\w*|drop|paste|scroll|toggle))\s*=\s*\\?["'`]/gi;

function checkHandlers(source) {
  const problems = [];
  source.split('\n').forEach((text, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(text)) return;
    for (const m of text.matchAll(HANDLER)) problems.push({ line: i + 1, message: `${m[1]}="..." is blocked on this page: use data-action or addEventListener` });
  });
  return problems;
}

/** The page's own scripts, without other sites. */
function scriptsOf(html) {
  return [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)]
    .map(m => m[1].split('?')[0])
    .filter(src => src.startsWith('/js/'));
}

function run() {
  const found = [];
  const pages = fs.readdirSync(PUBLIC).filter(f => f.endsWith('.html'));
  for (const page of pages) {
    const html = fs.readFileSync(path.join(PUBLIC, page), 'utf8');
    checkMarkup(html).forEach(p => found.push({ file: `public/${page}`, ...p }));
  }
  const scripts = new Set();
  for (const page of STRICT_PAGES) {
    const html = fs.readFileSync(path.join(PUBLIC, page), 'utf8');
    checkHandlers(html).forEach(p => found.push({ file: `public/${page}`, ...p }));
    scriptsOf(html).forEach(s => scripts.add(s));
  }
  for (const src of scripts) {
    const file = path.join(PUBLIC, src);
    if (fs.existsSync(file)) checkHandlers(fs.readFileSync(file, 'utf8')).forEach(p => found.push({ file: `public${src}`, ...p }));
  }
  return { found, pages: pages.length, scripts: scripts.size };
}

module.exports = { checkMarkup, checkHandlers, run, STRICT_PAGES };

if (require.main === module) {
  const { found, pages, scripts } = run();
  found.forEach(p => console.error(`${p.file}:${p.line}  ${p.message}`));
  if (found.length) {
    console.error(`\n${found.length} problem(s)`);
    process.exit(1);
  }
  console.log(`check:html passed (${pages} pages, ${scripts} scripts of strict pages)`);
}
