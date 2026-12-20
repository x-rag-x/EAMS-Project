'use strict';

/**
 * tests/_tool/impact.js
 * Acorn-based reverse-dependency import graph mapping changed files to affected tests.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const acorn = require('acorn');
const walk = require('acorn-walk');
const { ROOT_DIR } = require('./config');
const { walkFiles, discoverTests } = require('./discovery');

function extractRequireSpecifiers(filePath) {
  const specs = [];
  let src;
  try {
    src = fs.readFileSync(filePath, 'utf8');
  } catch {
    return specs;
  }
  let ast;
  try {
    ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
  } catch {
    try {
      ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
    } catch {
      return specs;
    }
  }
  walk.simple(ast, {
    CallExpression(node) {
      if (
        node.callee &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'require' &&
        node.arguments.length >= 1 &&
        node.arguments[0].type === 'Literal' &&
        typeof node.arguments[0].value === 'string'
      ) {
        specs.push(node.arguments[0].value);
      }
    },
  });
  return specs;
}

function resolveLocalModule(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, `${base}.js`, path.join(base, 'index.js')];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return path.relative(ROOT_DIR, c).replace(/\\/g, '/');
    }
  }
  return null;
}

function buildReverseDependencyGraph() {
  const dirs = ['routes', 'services', 'middleware', 'models', 'utils', 'validation', 'jobs', 'config', 'tests'];
  const allJs = [];
  for (const d of dirs) {
    const abs = path.join(ROOT_DIR, d);
    allJs.push(...walkFiles(abs, (full, name) => {
      if (!name.endsWith('.js')) return false;
      const rel = path.relative(ROOT_DIR, full).replace(/\\/g, '/');
      if (rel.startsWith('tests/_legacy/') || rel.startsWith('tests/_artifacts/')) return false;
      return true;
    }));
  }
  for (const rootFile of ['app.js', 'server.js']) {
    const p = path.join(ROOT_DIR, rootFile);
    if (fs.existsSync(p)) allJs.push(p);
  }

  const reverseGraph = new Map(); // targetRel -> Set<importerRel>
  for (const file of allJs) {
    const fromRel = path.relative(ROOT_DIR, file).replace(/\\/g, '/');
    const specs = extractRequireSpecifiers(file);
    for (const s of specs) {
      const targetRel = resolveLocalModule(file, s);
      if (!targetRel) continue;
      if (!reverseGraph.has(targetRel)) reverseGraph.set(targetRel, new Set());
      reverseGraph.get(targetRel).add(fromRel);
    }
  }
  return reverseGraph;
}

function getGitChangedFiles(sinceRef = 'HEAD') {
  try {
    const out = execFileSync('git', ['diff', '--name-only', sinceRef], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return [...new Set([...out.split('\n'), ...untracked.split('\n')].map((s) => s.trim()).filter(Boolean))];
  } catch {
    return [];
  }
}

function computeImpactedTests(changedFiles, { includeContracts = false } = {}) {
  const allTests = discoverTests();
  const normalized = (changedFiles || []).map((f) => f.replace(/\\/g, '/'));
  if (normalized.length === 0) {
    return {
      changedFiles: [],
      impacted: allTests.filter((t) => t.ring === 0 || t.ring === 1),
      reason: 'no-git-diff-default-ring0-1',
    };
  }

  const reverseGraph = buildReverseDependencyGraph();
  const visited = new Set();
  const queue = [...normalized];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    const importers = reverseGraph.get(cur);
    if (importers) {
      for (const imp of importers) {
        if (!visited.has(imp)) queue.push(imp);
      }
    }
  }

  const impactedSet = new Set();
  for (const t of allTests) {
    if (t.ring === 0) impactedSet.add(t.id);
    if (visited.has(t.relPath)) impactedSet.add(t.id);
    if (includeContracts && t.ring === 3) impactedSet.add(t.id);
    if (normalized.some((f) => f.startsWith('validation/')) && t.relPath.includes('validation')) impactedSet.add(t.id);
    if (normalized.some((f) => f.startsWith('models/')) && t.ring === 2) impactedSet.add(t.id);
    if (normalized.some((f) => f.startsWith('middleware/')) && t.ring === 4) impactedSet.add(t.id);
    if (normalized.some((f) => f.startsWith('jobs/')) && t.ring === 6) impactedSet.add(t.id);
    if (normalized.some((f) => f.startsWith('public/')) && t.ring === 8) impactedSet.add(t.id);
  }

  return {
    changedFiles: normalized,
    impacted: allTests.filter((t) => impactedSet.has(t.id)),
    reason: 'acorn-reverse-graph',
  };
}

module.exports = {
  extractRequireSpecifiers,
  buildReverseDependencyGraph,
  getGitChangedFiles,
  computeImpactedTests,
};
