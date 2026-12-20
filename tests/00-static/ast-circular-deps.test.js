'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { walkFiles } = require('../_tool/discovery');
const { extractRequireSpecifiers } = require('../_tool/impact');

const ROOT = path.resolve(__dirname, '../..');

// Full-backend pre-existing legacy cycles locked as a ratchet (zero NEW cycles allowed anywhere).
const KNOWN_LEGACY_CYCLES = new Set([
  'models/index.js -> models/leave.model.js -> utils/requestIds.js -> models/index.js',
  'models/index.js -> models/leave.model.js -> utils/requestIds.js -> utils/settingsCache.js -> models/index.js',
  'services/maintenanceWindow.service.js -> services/board.socket.js -> services/maintenanceWindow.service.js',
  'services/maintenanceWindow.service.js -> services/timetable.socket.js -> services/maintenanceWindow.service.js',
  'services/notify/legacy.js -> services/notify/index.js -> utils/logAction.js -> middleware/auth.js -> services/maintenanceWindow.service.js -> services/notify/legacy.js',
  'services/notify/legacy.js -> services/notify/index.js -> utils/logAction.js -> middleware/auth.js -> services/systemMaintenance.service.js -> services/notify/legacy.js',
  'services/timetableEffective.js -> services/ttRulebook.js -> services/timetableEffective.js',
  'services/ttAccess.js -> services/timetableEffective.js -> services/ttRulebook.js -> services/ttAccess.js',
  'utils/logAction.js -> middleware/auth.js -> middleware/pageAccess.js -> utils/logAction.js',
  'utils/logAction.js -> middleware/auth.js -> services/maintenanceWindow.service.js -> services/board.socket.js -> utils/logAction.js',
  'utils/logAction.js -> middleware/auth.js -> services/maintenanceWindow.service.js -> services/board.socket.js -> utils/timetableResolver.js -> utils/logAction.js',
  'utils/logAction.js -> middleware/auth.js -> services/maintenanceWindow.service.js -> services/ttAccess.js -> services/timetableEffective.js -> services/ttRulebook.js -> utils/logAction.js',
  'utils/logAction.js -> middleware/auth.js -> services/maintenanceWindow.service.js -> services/ttAccess.js -> utils/logAction.js',
  'utils/logAction.js -> middleware/auth.js -> services/maintenanceWindow.service.js -> utils/logAction.js',
  'utils/logAction.js -> middleware/auth.js -> services/systemMaintenance.service.js -> utils/logAction.js',
  'utils/logAction.js -> middleware/auth.js -> utils/logAction.js',
  'utils/mailer.js -> utils/googleMailer.js -> utils/mailer.js',
  'utils/teacherSchedule.js -> services/timingSets.service.js -> utils/teacherSchedule.js',
  'utils/timetableResolver.js -> utils/boardSessionBuilder.js -> utils/sessionRoomResolver.js -> utils/timetableResolver.js',
]);

function normRel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

function resolveLocal(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const c of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return normRel(c);
    }
  }
  return null;
}

describe('Ring 0 · Acorn AST Full-Backend Circular Dependency Detector', () => {
  it('introduces zero new circular require() cycles across all 8 backend directories', () => {
    const dirs = ['routes', 'services', 'middleware', 'models', 'jobs', 'utils', 'config', 'validation'];
    const files = [];
    for (const d of dirs) {
      files.push(...walkFiles(path.join(ROOT, d), (_, n) => n.endsWith('.js')));
    }
    assert.ok(files.length >= 400, `Expected >=400 backend JS files scanned, found ${files.length}`);

    const adj = new Map();
    for (const f of files) {
      const rel = normRel(f);
      const deps = new Set();
      for (const spec of extractRequireSpecifiers(f)) {
        const target = resolveLocal(f, spec);
        if (target && dirs.some((d) => target.startsWith(`${d}/`))) {
          deps.add(target);
        }
      }
      adj.set(rel, [...deps]);
    }

    const color = new Map();
    const cycles = new Set();
    const stack = [];

    function dfs(node) {
      color.set(node, 1);
      stack.push(node);
      for (const next of adj.get(node) || []) {
        const c = color.get(next) || 0;
        if (c === 1) {
          const idx = stack.indexOf(next);
          cycles.add([...stack.slice(idx), next].join(' -> '));
        } else if (c === 0) {
          dfs(next);
        }
      }
      stack.pop();
      color.set(node, 2);
    }

    for (const node of adj.keys()) {
      if (!color.get(node)) dfs(node);
    }

    const unexpected = [...cycles].filter((c) => !KNOWN_LEGACY_CYCLES.has(c));
    assert.equal(
      unexpected.length,
      0,
      `New circular require() cycles detected:\n${unexpected.join('\n')}`
    );
  });
});
