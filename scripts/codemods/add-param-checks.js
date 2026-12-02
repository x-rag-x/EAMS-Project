'use strict';

/**
 * scripts/codemods/add-param-checks.js (IV1-T3)
 * Adds registerParamChecks(router) to every route file in routes/ with parameterized routes.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const ROUTES_DIR = path.join(ROOT, 'routes');

function walk(dir) {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(walk(p));
    else if (e.name.endsWith('.js') && e.name !== 'index.js') out.push(p);
  }
  return out;
}

let updated = 0;
for (const file of walk(ROUTES_DIR)) {
  let src = fs.readFileSync(file, 'utf8');
  if (!/router\.(?:get|post|put|patch|delete|all)\(\s*['"][^'"]*:[A-Za-z0-9_]+/.test(src)) {
    continue;
  }
  if (src.includes('registerParamChecks')) {
    continue;
  }
  const relDepth = path.relative(path.dirname(file), path.join(ROOT, 'middleware/paramChecks')).replace(/\\/g, '/');
  const requireLine = `const { registerParamChecks } = require('${relDepth.startsWith('.') ? relDepth : './' + relDepth}');`;

  const match = src.match(/const\s+router\s*=\s*express\.Router\(\)\s*;/);
  if (!match) {
    console.warn('Skipped (no standard router decl):', path.relative(ROOT, file));
    continue;
  }
  const nl = src.includes('\r\n') ? '\r\n' : '\n';
  src = src.replace(match[0], `${match[0]}${nl}${requireLine}${nl}registerParamChecks(router);`);
  fs.writeFileSync(file, src, 'utf8');
  updated++;
}
console.log(`Updated ${updated} route file(s) with registerParamChecks(router).`);
