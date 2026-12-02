'use strict';

/**
 * scripts/codemods/errors-to-next.js (IV1-T4)
 *
 * AST codemod that rewrites catch-block `res.status(...).json({ ... err.message ... })`
 * responses inside Express route handlers to `return next(err);`, ensures `(req, res, next)`
 * includes `next`, and wraps async route handlers in `asyncHandler(...)`.
 *
 * Usage:
 *   node scripts/codemods/errors-to-next.js [--dry-run]
 */

const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const walk = require('acorn-walk');

const ROOT = path.resolve(__dirname, '../..');
const ROUTES_DIR = path.join(ROOT, 'routes');
const DRY_RUN = process.argv.includes('--dry-run');
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);

function listFiles(dir) {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(listFiles(p));
    else if (e.name.endsWith('.js') && e.name !== 'index.js') out.push(p);
  }
  return out;
}

function containsMemberErrMessage(node, errName) {
  let found = false;
  walk.simple(node, {
    MemberExpression(m) {
      if (
        !m.computed &&
        m.property && m.property.name === 'message' &&
        m.object && m.object.type === 'Identifier' && m.object.name === errName
      ) {
        found = true;
      }
    }
  });
  return found;
}

function isResStatusJsonCall(expr, errName) {
  if (!expr) return false;
  const target = expr.type === 'ReturnStatement' ? expr.argument : (expr.type === 'ExpressionStatement' ? expr.expression : null);
  if (!target || target.type !== 'CallExpression') return false;
  const callee = target.callee;
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return false;
  if (!['json', 'send'].includes(callee.property.name)) return false;

  // Walk down callee.object to verify it's rooted at `res`
  let root = callee.object;
  while (root) {
    if (root.type === 'CallExpression' && root.callee.type === 'MemberExpression') {
      root = root.callee.object;
    } else if (root.type === 'Identifier' && root.name === 'res') {
      break;
    } else {
      return false;
    }
  }
  if (!root || root.type !== 'Identifier' || root.name !== 'res') return false;
  return containsMemberErrMessage(target, errName);
}

function transformFile(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  let ast;
  try {
    ast = acorn.parse(src, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowHashBang: true,
      allowReturnOutsideFunction: true
    });
  } catch (e) {
    console.error('Parse error in', filePath, e.message);
    return { changed: false, replacements: 0 };
  }

  const edits = []; // { start, end, text }
  let needAsyncHandler = false;

  // Find all router.<method>(...) handlers
  walk.simple(ast, {
    CallExpression(callNode) {
      if (
        callNode.callee.type !== 'MemberExpression' ||
        callNode.callee.computed ||
        callNode.callee.object.type !== 'Identifier' ||
        callNode.callee.object.name !== 'router' ||
        !HTTP_METHODS.has(callNode.callee.property.name)
      ) {
        return;
      }

      for (const arg of callNode.arguments.slice(1)) {
        if (arg.type !== 'FunctionExpression' && arg.type !== 'ArrowFunctionExpression') continue;
        // Skip already wrapped
        if (arg.params.length < 2) continue;

        let handlerRewroteCatch = false;

        walk.simple(arg.body, {
          CatchClause(catchNode) {
            const errName = catchNode.param && catchNode.param.type === 'Identifier' ? catchNode.param.name : null;
            if (!errName) return;

            // Inspect direct statements and simple if-guarded statements inside catch body
            walk.simple(catchNode.body, {
              ReturnStatement(retNode) {
                if (isResStatusJsonCall(retNode, errName)) {
                  edits.push({ start: retNode.start, end: retNode.end, text: `return next(${errName});` });
                  handlerRewroteCatch = true;
                }
              },
              ExpressionStatement(stmtNode) {
                if (isResStatusJsonCall(stmtNode, errName)) {
                  edits.push({ start: stmtNode.start, end: stmtNode.end, text: `return next(${errName});` });
                  handlerRewroteCatch = true;
                }
              }
            });
          }
        });

        if (handlerRewroteCatch) {
          // Ensure 3rd parameter `next` exists
          if (arg.params.length === 2) {
            const p2 = arg.params[1];
            edits.push({ start: p2.end, end: p2.end, text: ', next' });
          }
          // Wrap async handler in asyncHandler(...)
          if (arg.async) {
            needAsyncHandler = true;
            edits.push({ start: arg.start, end: arg.start, text: 'asyncHandler(' });
            edits.push({ start: arg.end, end: arg.end, text: ')' });
          }
        }
      }
    }
  });

  if (edits.length === 0) {
    return { changed: false, replacements: 0 };
  }

  // Apply edits back-to-front; preserve deterministic order when start == end
  edits.sort((a, b) => (b.start - a.start) || (b.end - a.end));
  let out = src;
  for (const ed of edits) {
    out = out.slice(0, ed.start) + ed.text + out.slice(ed.end);
  }

  if (needAsyncHandler && !/\basyncHandler\b/.test(src)) {
    const relPath = path.relative(path.dirname(filePath), path.join(ROOT, 'utils/asyncHandler')).replace(/\\/g, '/');
    const reqLine = `const asyncHandler = require('${relPath.startsWith('.') ? relPath : './' + relPath}');`;
    const nl = out.includes('\r\n') ? '\r\n' : '\n';
    const routerMatch = out.match(/const\s+router\s*=\s*express\.Router\(\)\s*;/);
    if (routerMatch) {
      out = out.replace(routerMatch[0], `${reqLine}${nl}${routerMatch[0]}`);
    } else {
      out = `${reqLine}${nl}${out}`;
    }
  }

  if (!DRY_RUN) {
    fs.writeFileSync(filePath, out, 'utf8');
  }
  return { changed: true, replacements: edits.length };
}

let filesChanged = 0;
let totalEdits = 0;
for (const file of listFiles(ROUTES_DIR)) {
  const res = transformFile(file);
  if (res.changed) {
    filesChanged++;
    totalEdits += res.replacements;
    console.log(`${DRY_RUN ? '[DRY]' : '[OK]'} ${path.relative(ROOT, file)} (${res.replacements} edits)`);
  }
}
console.log(`Done. Files touched: ${filesChanged}, total AST edits: ${totalEdits}`);
