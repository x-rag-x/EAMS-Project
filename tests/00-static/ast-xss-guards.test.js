'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const walk = require('acorn-walk');
const { walkFiles } = require('../_tool/discovery');

const ROOT = path.resolve(__dirname, '../..');

function parseFile(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  try {
    return acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
  } catch {
    return acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
  }
}

describe('Ring 0 · Acorn AST XSS & Dangerous Sink Guard', () => {
  it('public/js/ contains zero eval(), new Function(), or document.write() calls', () => {
    const files = walkFiles(path.join(ROOT, 'public/js'), (_, n) => n.endsWith('.js'));
    assert.ok(files.length > 50, `Expected >50 public/js files, found ${files.length}`);

    const violations = [];
    for (const f of files) {
      let ast;
      try { ast = parseFile(f); } catch { continue; }
      const rel = path.relative(ROOT, f).replace(/\\/g, '/');
      walk.simple(ast, {
        CallExpression(node) {
          if (node.callee.type === 'Identifier' && node.callee.name === 'eval') {
            violations.push(`${rel}: eval()`);
          }
          if (
            node.callee.type === 'MemberExpression' &&
            node.callee.object.type === 'Identifier' &&
            node.callee.object.name === 'document' &&
            node.callee.property.type === 'Identifier' &&
            (node.callee.property.name === 'write' || node.callee.property.name === 'writeln')
          ) {
            violations.push(`${rel}: document.${node.callee.property.name}()`);
          }
        },
        NewExpression(node) {
          if (node.callee.type === 'Identifier' && node.callee.name === 'Function') {
            violations.push(`${rel}: new Function()`);
          }
        },
      });
    }
    assert.equal(violations.length, 0, `Dangerous XSS sinks found:\n${violations.join('\n')}`);
  });

  it('Testing Tool UI client (tests/_tool/ui-server/public/app.js) uses zero innerHTML assignments', () => {
    const uiJs = path.join(ROOT, 'tests/_tool/ui-server/public/app.js');
    const ast = parseFile(uiJs);
    const sinks = [];
    walk.simple(ast, {
      AssignmentExpression(node) {
        if (
          node.left.type === 'MemberExpression' &&
          node.left.property.type === 'Identifier' &&
          (node.left.property.name === 'innerHTML' || node.left.property.name === 'outerHTML')
        ) {
          sinks.push(node.left.property.name);
        }
      },
    });
    assert.equal(sinks.length, 0, `UI client must remain DOM-only (found: ${sinks.join(', ')})`);
  });
});
