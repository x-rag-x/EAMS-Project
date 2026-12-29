'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { walkFiles } = require('../_tool/discovery');

const ROOT = path.resolve(__dirname, '../..');

/** Reads that want every row, also those of semesters that have ended, and why. */
const ALL_ROWS = {
  'routes/dashboard.routes.js': 'counts documents',
  'routes/system.routes.js': 'exports, counts or clears everything',
  'routes/assignments.routes.js': 'one row by its id',
  'services/archive/vault.js': 'the history of an archived class',
  'services/export/otherPages.materializer.js': 'the full export',
  'utils/assignmentAuth.js': 'the rule about ended rows itself; counts whether there are any'
};

/** The text of each call on M.Assignment, up to the bracket that closes it. */
function calls(source) {
  return [...source.matchAll(/\bM\.Assignment\.(find|findOne|findById|exists|distinct|countDocuments|estimatedDocumentCount|aggregate|deleteMany|updateMany)\(/g)].map(m => {
    let depth = 0;
    let end = m.index + m[0].length - 1;
    do { depth += { '(': 1, ')': -1 }[source[end]] || 0; end += 1; } while (depth && end < source.length);
    return source.slice(m.index, end);
  });
}

describe('Ring 0 · Who reads the assignments', () => {
  it('every read says whether it wants the ended ones', () => {
    const open = ['routes', 'services', 'middleware', 'models', 'jobs', 'utils', 'config']
      .flatMap(d => walkFiles(path.join(ROOT, d), (_, n) => n.endsWith('.js')))
      .flatMap(f => calls(fs.readFileSync(f, 'utf8')).map(call => ({ file: path.relative(ROOT, f).split(path.sep).join('/'), call })))
      .filter(({ call }) => !/endedAt|withOpenTerms|CURRENT/.test(call));
    // A filter kept in a variable has to be set up in the same file
    const unknown = open.filter(({ file, call }) => !ALL_ROWS[file] && !(/\((filter|teacherFilter)\)$/.test(call) && /endedAt: null/.test(fs.readFileSync(path.join(ROOT, file), 'utf8'))));
    assert.deepEqual(unknown, [], 'Add endedAt: null, or withOpenTerms() for access to registers');
    assert.deepEqual(Object.keys(ALL_ROWS).filter(f => !open.some(o => o.file === f)), [], 'These no longer read every row: take them off the list');
  });
});
