'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { walkFiles } = require('../_tool/discovery');

const ROOT = path.resolve(__dirname, '../..');
const files = ['routes', 'services', 'middleware', 'models', 'jobs', 'utils', 'config']
  .flatMap(d => walkFiles(path.join(ROOT, d), (_, n) => n.endsWith('.js')))
  .map(f => ({ name: path.relative(ROOT, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }));

/** Every place that writes a class, and why it cannot move it to another semester. */
const CLASS_WRITERS = {
  'routes/autoGen.routes.js': 'room only',
  'routes/classes.routes.js': 'the semester of a new class comes from its batch; an edit never saves one',
  'services/archive/runner.js': 'archive state only',
  'services/archive/undo.js': 'archive state only',
  'services/batchSemesterSync.js': 'the switch',
  'services/terms/switchContext.js': 'the switch: hall and reps, the semester goes through batchSemesterSync',
  'services/bulk/commit.js': 'the semester of a new class comes from its batch',
  'utils/roleAssign.js': 'advisors only'
};
const WRITE = /\bM\.Class\.(?:create|insertMany|bulkWrite|updateOne|updateMany|findByIdAndUpdate|findOneAndUpdate|replaceOne|collection)\b/g;

/** The text of a call, from its first bracket to the one that closes it. */
function callAt(text, from) {
  const open = text.indexOf('(', from);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    if (text[i] === ')' && (depth -= 1) === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

describe('Ring 0 · Only the semester switch changes the semester of a class', () => {
  it('nobody new writes classes', () => {
    const found = files.filter(f => f.text.match(WRITE)).map(f => f.name);
    assert.deepEqual(found.filter(f => !CLASS_WRITERS[f]), [], 'Check that it cannot change sem or year, then add it to CLASS_WRITERS');
    assert.deepEqual(Object.keys(CLASS_WRITERS).filter(f => !found.includes(f)), [], 'These no longer write classes: take them off the list');
  });

  it('no update of a class names its semester or year', () => {
    const bad = [];
    for (const { name, text } of files) {
      if (name === 'services/batchSemesterSync.js') continue;
      for (const m of text.matchAll(WRITE)) {
        const call = callAt(text, m.index);
        if (!m[0].endsWith('create') && /\b(?:sem|year)\b\s*[:,}]/.test(call)) bad.push(`${name}: ${call.slice(0, 120)}`);
      }
    }
    assert.deepEqual(bad, []);
  });

  it('only the switch moves the classes of a batch', () => {
    const users = files.filter(f => /syncClassesForBatch/.test(f.text)).map(f => f.name);
    assert.deepEqual(users.filter(f => !['services/batchSemesterSync.js', 'services/terms/switchContext.js'].includes(f)), []);
  });

  it('nobody sets the semester on a loaded class', () => {
    const bad = files.filter(f => /\b(?:cls|klass|classDoc|clsDoc|section)\.(?:sem|year)\s*=[^=]/.test(f.text)).map(f => f.name);
    assert.deepEqual(bad, []);
  });
});
