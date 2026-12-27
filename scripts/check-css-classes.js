'use strict';

/**
 * scripts/check-css-classes.js
 * Static guard (BUG-103): fails when any .tt-cvc-* class used in conflictCenter.module.js
 * loses its CSS rule in public/css/timetableCvc.css.
 * Popup-frame classes replaced by public/css/popup.css are explicitly allowlisted.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const POPUP_OWNED = new Set([
  'tt-cvc-m-hd',
  'tt-cvc-m-eyebrow',
  'tt-cvc-m-title',
  'tt-cvc-m-sub',
  'tt-cvc-m-close',
  'tt-cvc-m-ft'
]);

const JS_HOOK_CLASSES = new Set([
  'tt-cvc-clash-go',
  'tt-cvc-cm-resolve',
  'tt-cvc-cm-thread',
  'tt-cvc-next-act',
  'tt-cvc-rej-chip'
]);

function extractClassNames(jsSource, prefix) {
  const found = new Set();
  const classAttrRe = /class\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = classAttrRe.exec(jsSource))) {
    const val = (m[1] || m[2] || '').replace(/\$\{[^}]*\}/g, ' ');
    for (const tok of val.split(/\s+/)) {
      if (tok && tok.startsWith(prefix) && !tok.endsWith('--') && /^[a-z0-9_-]+$/i.test(tok)) {
        found.add(tok);
      }
    }
  }
  const classListRe = /classList\.(?:add|remove|toggle)\(([^)]+)\)/g;
  while ((m = classListRe.exec(jsSource))) {
    for (const q of m[1].matchAll(/['"]([^'"]+)['"]/g)) {
      if (q[1].startsWith(prefix)) found.add(q[1]);
    }
  }
  return found;
}

function checkCvcClasses() {
  const jsPath = path.join(ROOT, 'public/js/modules/conflictCenter.module.js');
  const cssPath = path.join(ROOT, 'public/css/timetableCvc.css');
  const js = fs.readFileSync(jsPath, 'utf8');
  const css = fs.readFileSync(cssPath, 'utf8');
  const used = extractClassNames(js, 'tt-cvc-');
  const missing = [...used]
    .filter(cls => !POPUP_OWNED.has(cls) && !JS_HOOK_CLASSES.has(cls) && !new RegExp(`\\.${cls}(?![a-z0-9_-])`, 'i').test(css))
    .sort();
  return { usedCount: used.size, missing };
}

module.exports = { extractClassNames, checkCvcClasses, POPUP_OWNED };

if (require.main === module) {
  const { usedCount, missing } = checkCvcClasses();
  if (missing.length) {
    console.error(`Missing CSS rules in public/css/timetableCvc.css (${missing.length}):`);
    for (const cls of missing) console.error(`  .${cls}`);
    process.exit(1);
  }
  console.log(`check:css passed (${usedCount} tt-cvc-* classes verified)`);
}
