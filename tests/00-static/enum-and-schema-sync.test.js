'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { walkFiles } = require('../_tool/discovery');
const M = require('../../models');
const fields = require('../../validation/fields');
const { DEFAULT_SETTINGS_MAP } = require('../../config/defaultSettings');
const { validateSettingDomain } = require('../../config/settingsSchema');

const ROOT = path.resolve(__dirname, '../..');

const SCHEMA_DOMAIN_MODELS = {
  'assignments.schema.js': ['Assignment'],
  'autoGen.schema.js': ['AutoGenDraft', 'AutoGenRun'],
  'bulk.schema.js': ['BulkImportBatch'],
  'controller.schema.js': ['BroadcastHistory'],
  'device.schema.js': ['DeviceReplacementRequest', 'StudentDevice'],
  'exams.schema.js': ['SemesterSubjectSet', 'Exam', 'HallShift'],
  'grievances.schema.js': ['Grievance'],
  'hostel.schema.js': ['Hostel', 'HostelAttendance', 'MovementEvent', 'HostelLeave'],
  'liveSession.schema.js': ['LiveSession'],
  'participation.schema.js': ['SemesterSubjectSet'],
  'scratchpad.schema.js': ['ScratchpadShare'],
  'semesterSubjectSet.schema.js': ['SemesterSubjectSet', 'Subject'],
  'students.schema.js': ['Student'],
  'subjects.schema.js': ['Subject'],
  'system.schema.js': ['BroadcastHistory'],
  'timetable.schema.js': ['TimetableUserState', 'SmartBoard'],
  'timetableWorkspace.schema.js': ['WorkspaceComment', 'TimetableUserState', 'WorkspaceLink'],
  'trust.schema.js': ['TrustDispute'],
  'users.schema.js': ['Student'],
};

describe('Ring 0 · Validation, Model, Enum & Settings Schema Sync', () => {
  it('all 64 validation/*.js modules load without syntax or import errors', () => {
    const files = walkFiles(path.join(ROOT, 'validation'), (_, n) => n.endsWith('.js'));
    assert.ok(files.length >= 64, `Expected >=64 validation modules, got ${files.length}`);
    for (const f of files) {
      const mod = require(f);
      assert.ok(mod && (typeof mod === 'object' || typeof mod === 'function'), `${path.basename(f)} must export schemas`);
    }
  });

  it('all models export cleanly via models/index.js and config/db.js enables global runValidators', () => {
    const keys = Object.keys(M);
    assert.ok(keys.length >= 40, `Expected >=40 exported models, found ${keys.length}`);
    for (const required of ['Teacher', 'Student', 'User', 'Department', 'Class', 'Subject', 'LoginSession']) {
      assert.ok(M[required], `Missing core model M.${required}`);
    }
    const dbSrc = fs.readFileSync(path.join(ROOT, 'config/db.js'), 'utf8');
    assert.ok(dbSrc.includes("mongoose.set('runValidators', true)"), 'config/db.js must enable global runValidators');
  });

  it('fields.enumOf mirrors Mongoose enumValues and no schema hand-copies domain model enums', () => {
    const s = fields.enumOf(M.Hostel, 'status');
    assert.equal(s.safeParse('active').success, true);
    assert.equal(s.safeParse('bogus').success, false);

    const validationDir = path.join(ROOT, 'validation');
    const violations = [];
    for (const [file, modelNames] of Object.entries(SCHEMA_DOMAIN_MODELS)) {
      const src = fs.readFileSync(path.join(validationDir, file), 'utf8');
      const modelEnumMap = new Map();
      for (const mName of modelNames) {
        const model = M[mName];
        if (!model || !model.schema) continue;
        model.schema.eachPath((p, st) => {
          if (Array.isArray(st.enumValues) && st.enumValues.length >= 2) {
            const key = [...st.enumValues].filter((v) => v !== null && v !== '').map(String).sort().join('|');
            if (key) modelEnumMap.set(key, `${mName}.${p}`);
          }
        });
      }
      for (const m of src.matchAll(/z\.enum\(\s*\[([^\]]+)\]\s*\)/g)) {
        const raw = m[1].split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
        const key = [...raw].sort().join('|');
        if (modelEnumMap.has(key)) {
          violations.push(`${file} copies ${modelEnumMap.get(key)} (${JSON.stringify(raw)})`);
        }
      }
    }
    assert.deepStrictEqual(violations, [], `Hand-copied model enums found:\n${violations.join('\n')}`);
  });

  it('every DEFAULT_SETTINGS_MAP domain + college_ips passes settingsSchema validation unchanged', () => {
    const keys = Object.keys(DEFAULT_SETTINGS_MAP);
    assert.ok(keys.length >= 20, `Expected >=20 default settings domains, found ${keys.length}`);
    for (const [key, entry] of Object.entries(DEFAULT_SETTINGS_MAP)) {
      const checked = validateSettingDomain(key, entry.value);
      assert.equal(checked.ok, true, `Default setting failed for ${key}: ${JSON.stringify(checked.details)}`);
    }
    assert.equal(validateSettingDomain('college_ips', ['127.0.0.1', '192.168.1.0/24']).ok, true);
    assert.equal(validateSettingDomain('college_ips', ['999.999.999.999']).ok, false);
    assert.equal(validateSettingDomain('security', { maxLoginAttempts: 'not-a-num' }).ok, false);
    assert.equal(validateSettingDomain('security', { bogusInjectedField: true }).ok, false);
    assert.equal(validateSettingDomain('nonExistentDomain', { a: 1 }).ok, false);
  });

  it('archive dataMap covers every Student/Class-referencing model with valid schema paths', () => {
    const dataMap = require('../../services/archive/dataMap');
    const mongoose = require('mongoose');
    const FIELD = /(student(Id|Ids|TrackId|RegNo)\b|(^|\.)students$|markedStudents$|notifiedStudents$|registerNo$|regNo$|RegNo$|classIds?$|substituteRep|repStudent|recipientId$)/;

    function pointsAtStudents(schema, seen = new Set()) {
      let found = false;
      schema.eachPath((name, type) => {
        const ref = (type.options && type.options.ref) || (type.caster && type.caster.options && type.caster.options.ref);
        if (FIELD.test(name) || ref === 'Student' || ref === 'Class') found = true;
        const sub = type.schema || (type.caster && type.caster.schema);
        if (sub && !seen.has(sub)) { seen.add(sub); if (pointsAtStudents(sub, seen)) found = true; }
      });
      return found;
    }

    function hasPath(schema, dotted) {
      if (dotted === '_id' || schema.path(dotted)) return true;
      const parts = dotted.split('.');
      for (let i = parts.length - 1; i > 0; i--) {
        const type = schema.path(parts.slice(0, i).join('.'));
        const sub = type && (type.schema || (type.caster && type.caster.schema));
        if (sub) return hasPath(sub, parts.slice(i).join('.'));
        if (type && type.instance === 'Mixed') return true;
      }
      return schema.pathType(dotted) === 'nested';
    }

    const queryKeys = (q) => Object.entries(q).flatMap(([k, v]) => (k === '$or' || k === '$and' ? v.flatMap(queryKeys) : [k]));
    const models = new Map();
    for (const m of Object.values(M)) if (m && m.schema && m.modelName) models.set(m.modelName, m);

    const listed = new Set(dataMap.map((e) => e.model));
    // Pre-existing drift locked as a shrink-only ratchet (new models must be added to archive/dataMap.js).
    const KNOWN_UNMAPPED_MODELS = new Set([
      'MxmDay',
      'MxmOp',
      'MxmVersion',
      'MxmMonthState',
      'TimetableExport',
      'OdRetroClaim',
    ]);
    const missing = [...models]
      .filter(([, m]) => pointsAtStudents(m.schema))
      .map(([name]) => name)
      .filter((n) => !listed.has(n));
    const unexpectedMissing = missing.filter((n) => !KNOWN_UNMAPPED_MODELS.has(n));
    const staleRatchet = [...KNOWN_UNMAPPED_MODELS].filter((n) => !missing.includes(n));
    assert.deepStrictEqual(unexpectedMissing, [], `New models missing from archive/dataMap.js: ${unexpectedMissing.join(', ')}`);
    assert.deepStrictEqual(staleRatchet, [], `Models now mapped — remove from KNOWN_UNMAPPED_MODELS: ${staleRatchet.join(', ')}`);

    const ctx = {
      batch: '2022-2026',
      graduateIds: [new mongoose.Types.ObjectId()],
      graduateTrackIds: ['TR-1'],
      graduateRegNos: ['7140'],
      arrearIds: [new mongoose.Types.ObjectId()],
      arrearTrackIds: ['TR-ARREAR'],
      grievanceIds: [new mongoose.Types.ObjectId()],
      solvedBefore: new Date('2026-09-01'),
      classIds: [new mongoose.Types.ObjectId()],
      classRefs: ['C1'],
    };
    for (const e of dataMap.filter((x) => x.select)) {
      const q = e.select(ctx);
      const qk = queryKeys(q);
      assert.ok(qk.length > 0, `${e.model}: empty archive selector would match whole collection`);
      for (const key of qk) {
        assert.ok(hasPath(models.get(e.model).schema, key), `${e.model}: archive selector references missing path "${key}"`);
      }
    }
  });
});
