const crypto = require('crypto');

const mongoose = require('mongoose');
mongoose.set('runValidators', true);
const cfg = require('./index');
const bcrypt = require('@node-rs/bcrypt');
const M = require('../models');
const { startSessionMonitor } = require('../utils/sessionMonitor');
const { logAction } = require('../utils/logAction');
const { normalizeYearRange, toBatchTrackId } = require('../utils/yearFormat');

const { DEFAULT_SETTINGS_LIST } = require('./defaultSettings');
const { syncActiveLoginSessions } = require('../utils/sessionMigration');
const { mergeDuplicateClassAttendance } = require('../utils/attendanceMigration');

mongoose.connection.on('error', err => {
  console.warn('   [MongoDB Connection Warning]:', err.message);
});
mongoose.connection.on('disconnected', () => {
  console.warn('   [MongoDB Disconnected]: Connection lost. Waiting for automatic reconnection...');
});
mongoose.connection.on('reconnected', () => {
  console.log('   ✓ MongoDB reconnected successfully');
});

const isDevFastBoot = process.env.MUSTER_DEV_RUNNER === '1' ||
  process.env.FAST_DEV_BOOT === 'true' ||
  cfg.NODE_ENV === 'development';

mongoose.connect(cfg.MONGO_URI, {
  dbName: cfg.DB_NAME,
  maxPoolSize: 20,
  minPoolSize: isDevFastBoot ? 0 : 1,
  maxIdleTimeMS: 60000,
  heartbeatFrequencyMS: 10000,
  retryReads: true,
  retryWrites: true,
  socketTimeoutMS: 45000,
  connectTimeoutMS: 30000,
  serverSelectionTimeoutMS: 15000,
  bufferTimeoutMS: 30000,
  autoIndex: process.env.AUTO_INDEX === 'true' ? true : !isDevFastBoot
})
  .then(async() => {
    console.log(`  [3/4] Database      →  MongoDB connected (${cfg.DB_NAME})`);
    const [, settingsByKey] = await Promise.all([
      seedAdmin(),
      seedSettings()
    ]);
    await Promise.all([
      seedAcademicYear(settingsByKey),
      seedStudent(settingsByKey),
      seedTeacher(settingsByKey),
      initAggregatedCounts()
    ]);
    startSessionMonitor();
    if (isDevFastBoot) {
      if (process.env.SKIP_STARTUP_MIGRATIONS !== 'true') {
        const bgTimer = setTimeout(() => {
          Promise.all([
            syncActiveLoginSessions(),
            backfillLeaveRequestIds()
          ]).catch(() => {});
        }, 12000);
        if (bgTimer.unref) bgTimer.unref();
      }
    } else {
      await Promise.all([
        syncActiveLoginSessions(),
        mergeDuplicateClassAttendance(),
        backfillLeaveRequestIds()
      ]);
    }
    console.log(`  [4/4] System State  →  Admin user verified · Default settings loaded · Telemetry synced`);
    console.log(`\n  ✔ Muster Server is ready for access → http://localhost:${process.env.PORT || cfg.PORT || 3000}\n`);
  })
  .catch(err => { console.error('  [!] MongoDB error:', err.message); process.exit(1); });

async function seedSettings() {
  const existingDocs = await M.Settings.find({}).lean();
  const byKey = new Map(existingDocs.map(doc => [doc.key, doc]));

  const toCreate = [];
  const bulkOps = [];

  for (const d of DEFAULT_SETTINGS_LIST) {
    const exists = byKey.get(d.key);
    if (!exists) {
      const doc = { card: d.card, key: d.key, value: d.value, updatedBy: 'system' };
      toCreate.push(doc);
      byKey.set(d.key, doc);
    } else {
      const curVal = exists.value || {};
      const missingKeys = Object.keys(d.value).filter(k => curVal[k] === undefined);
      if (exists.card !== d.card || missingKeys.length > 0) {
        const updatedVal = { ...d.value, ...curVal };
        bulkOps.push({
          updateOne: {
            filter: { key: d.key },
            update: { $set: { card: d.card, value: updatedVal } }
          }
        });
        exists.card = d.card;
        exists.value = updatedVal;
      }
    }
  }

  if (toCreate.length > 0) {
    await M.Settings.insertMany(toCreate, { ordered: false }).catch(() => {});
  }
  if (bulkOps.length > 0) {
    await M.Settings.bulkWrite(bulkOps, { ordered: false });
  }

  // Migrate legacy boolean settings into grouped card format (only if legacy doc exists)
  const legacySettings = byKey.get('settings');
  if (legacySettings && legacySettings.value) {
    const leg = legacySettings.value;
    const legacyUpdates = [];

    const pagesDoc = byKey.get('pages');
    if (pagesDoc) {
      const toTri = (val) => (typeof val === 'string' ? val : (val === false ? 'disabled' : 'enabled'));
      const pVal = {
        pageStudents:   toTri(leg.pageStudents || pagesDoc.value?.pageStudents),
        pageTeachers:   toTri(leg.pageTeachers || pagesDoc.value?.pageTeachers),
        pageController: toTri(leg.pageController || pagesDoc.value?.pageController || 'enabled'),
        pageRooms:      toTri(leg.pageRooms || pagesDoc.value?.pageRooms || 'enabled'),
        pageManage:     toTri(leg.pageManage || pagesDoc.value?.pageManage),
        pageBulk:       toTri(leg.pageBulk || pagesDoc.value?.pageBulk),
        pageTimeTable:  toTri(leg.pageTimeTable || pagesDoc.value?.pageTimeTable || 'enabled'),
        pageSelector:   toTri(leg.pageSelector || pagesDoc.value?.pageSelector || 'enabled'),
      };
      legacyUpdates.push(M.Settings.findOneAndUpdate({ key: 'pages' }, { $set: { value: pVal } }));
    }

    const attDoc = byKey.get('attendance');
    if (attDoc) {
      const aVal = {
        ...attDoc.value,
        markAttendance: leg.markAttendance !== undefined ? leg.markAttendance : attDoc.value.markAttendance,
        liveSessions: leg.liveSessions !== undefined ? leg.liveSessions : attDoc.value.liveSessions,
        forwardToRep: leg.forwardToRep !== undefined ? leg.forwardToRep : attDoc.value.forwardToRep,
      };
      legacyUpdates.push(M.Settings.findOneAndUpdate({ key: 'attendance' }, { $set: { value: aVal } }));
    }

    const modDoc = byKey.get('models');
    if (modDoc) {
      const mVal = {
        ...modDoc.value,
        modelBackup: leg.modelBackup !== undefined ? leg.modelBackup : modDoc.value.modelBackup,
        modelUndo: leg.modelUndo !== undefined ? leg.modelUndo : modDoc.value.modelUndo,
        modelAddStudent: leg.modelAddStudent !== undefined ? leg.modelAddStudent : modDoc.value.modelAddStudent,
        modelExportSheet: leg.modelExportSheet !== undefined ? leg.modelExportSheet : modDoc.value.modelExportSheet,
        moduleDelUseAdminPass: leg.moduleDelUseAdminPass !== undefined ? leg.moduleDelUseAdminPass : modDoc.value.moduleDelUseAdminPass,
      };
      legacyUpdates.push(M.Settings.findOneAndUpdate({ key: 'models' }, { $set: { value: mVal } }));
    }

    if (legacyUpdates.length > 0) {
      await Promise.all(legacyUpdates);
    }
  }

  // Set default maintenance fields if missing in legacy records
  const maintDoc = byKey.get('maintenance');
  if (maintDoc && maintDoc.value && maintDoc.value.affectedRoles === undefined) {
    await M.Settings.findOneAndUpdate(
      { key: 'maintenance', 'value.affectedRoles': { $exists: false } },
      { $set: { 'value.affectedRoles': ['teacher', 'student'], 'value.endTime': null, 'value.startedAt': null } }
    );
  }

  // Log server initialization event without blocking dev fast boot
  const logPromise = logAction(
    null, 'SYSTEM', 'system',
    'Server Started',
    'Muster server started successfully.',
    'system', 'info', '127.0.0.1', '',
    { module: 'system', subType: 'action', trackId: 'TR-SYS-001' }
  ).catch(() => {});
  if (!isDevFastBoot) {
    await logPromise;
  }

  return byKey;
}

  async function seedAdmin() {
    // Seed default admin account in Teacher and User collections
    const adminExists = await M.Teacher.findOne({ username: 'admin' });
    if (adminExists) {
      // Ensure shadow User record is normalized to role: 'teacher' and matches trackId
      const shadowUser = await M.User.findOne({ username: 'admin' });
      if (!shadowUser) {
        await M.User.create({ username: 'admin', role: 'teacher', trackId: adminExists.trackId || 'TR-ADMIN001', status: 'active', bootstrapPending: Boolean(adminExists.bootstrapPending) });
      } else if (shadowUser.role !== 'teacher' || !shadowUser.trackId || shadowUser.bootstrapPending !== Boolean(adminExists.bootstrapPending)) {
        await M.User.updateOne({ username: 'admin' }, { $set: { role: 'teacher', trackId: adminExists.trackId || 'TR-ADMIN001', bootstrapPending: Boolean(adminExists.bootstrapPending) } });
      }
    }
    else {
      let adminPass = cfg.ADMIN_PASSWORD || process.env.adminPassword;
      const isDefault = !adminPass;
      if (!adminPass) {
        adminPass = crypto.randomBytes(12).toString('hex') + '!Aa1';
        console.warn('   [BOOTSTRAP] No ADMIN_PASSWORD configured. Generated secure bootstrap password:', adminPass);
      }
      const hash = await bcrypt.hash(adminPass, cfg.BCRYPT_ROUNDS);
      const now = new Date();
      await M.Teacher.create({
        fullName: 'Administrator',
        firstName: 'Admin',
        lastName: null,
        username: 'admin',
        password: hash,
        trackId: 'TR-ADMIN001',
        designation: 'System Administrator',
        specials: [{ option: 'isAdmin', value: true, key: '' }],
        pageRights: [{
          page: '*',
          module: '*',
          accessRole: 'sudoAdmin',
          scope: 'institution',
          deptId: null,
          actions: ['view', 'create', 'edit', 'delete', 'approve', 'export', 'assign', 'publish'],
          enabled: true
        }],
        mustChangePassword: true,
        bootstrapPending: true,
        isDefaultPassword: isDefault,
        firstBootAt: now
      });
      // Create shadow User record for unified session tracking with role: 'teacher'
      const userExists = await M.User.findOne({ username: 'admin' });
      if (!userExists) {
        await M.User.create({ username: 'admin', role: 'teacher', trackId: 'TR-ADMIN001', status: 'active', bootstrapPending: true });
      } else {
        await M.User.updateOne({ username: 'admin' }, { $set: { role: 'teacher', bootstrapPending: true } });
      }
      console.log('   • Created initial admin user (bootstrapPending: true)');
    }
  }

  async function seedStudent(settingsByKey){
    const autoSeedData = settingsByKey ? settingsByKey.get('autoSeedData') : await M.Settings.findOne({ key: 'autoSeedData'}).lean();
    
    if(autoSeedData && autoSeedData.value && autoSeedData.value.autoSeedData) {
      const stdExists = await M.User.findOne({ role: 'student' });
      if (!stdExists) {
        const studentPass = cfg.STUDENT_PASSWORD || process.env.studentPassword;
        if (!studentPass) {
          console.warn('   [WARNING] STUDENT_PASSWORD not set. Skipping test student seed.');
          return;
        }
        const hash = await bcrypt.hash(studentPass, cfg.BCRYPT_ROUNDS);
        let dept = await M.Department.findOne();
        if (!dept) {
          dept = await M.Department.create({ name: 'Computer Science and Engineering', code: 'CSE', trackId: 'DP-CSE001' });
        }
        await M.Student.create({
          fullName: 'Test Student',
          password: hash,
          username: 'student',
          trackId: 'TR-STD001',
          registerNo: '2022A7PS0203P',
          deptId: dept._id
        });
        await M.User.create({ username: 'student', role: 'student', trackId: 'TR-STD001', status: 'active' });
        await logAction(
          null, 'SYSTEM', 'system',
          'Student Created',
          'Test Student created successfully.',
          'system', 'info', '127.0.0.1', '',
          { module: 'system', subType: 'entry-create', trackId: 'TR-STD001' }
        );
        console.log(`Test Student Created successfully`);
      }
    }
  }

  async function seedTeacher(settingsByKey){
    const autoSeedData = settingsByKey ? settingsByKey.get('autoSeedData') : await M.Settings.findOne({ key: 'autoSeedData'}).lean();
    
    if(autoSeedData && autoSeedData.value && autoSeedData.value.autoSeedData) {
      const tecExists = await M.User.findOne({ role: 'teacher' });
      if (!tecExists) {
        const teacherPass = cfg.TEACHER_PASSWORD || process.env.teacherPassword;
        if (!teacherPass) {
          console.warn('   [WARNING] TEACHER_PASSWORD not set. Skipping test teacher seed.');
          return;
        }
        const hash = await bcrypt.hash(teacherPass, cfg.BCRYPT_ROUNDS);
        const dept = await M.Department.findOne();
        await M.Teacher.create({fullName: 'Test Teacher', password: hash, username: 'teacher', trackId: 'TR-TEC001', empId: 'EMP001', deptId: dept ? dept._id : undefined});
        await M.User.create({ username: 'teacher', role: 'teacher', trackId: 'TR-TEC001', status: 'active' });
        await logAction(
          null, 'SYSTEM', 'system',
          'Teacher Created',
          'Test Teacher created successfully.',
          'system', 'info', '127.0.0.1', '',
          { module: 'system', subType: 'entry-create', trackId: 'TR-TEC001' }
        );
        console.log(`Test Teacher Created successfully`);
      }
    }
  }

  async function seedAcademicYear(settingsByKey) {
    try {
      const yearCount = await M.Year.countDocuments();
      if (yearCount === 0) {
        console.log(`> Checking Academic Year...`);
        const acadSetting = settingsByKey ? settingsByKey.get('academic') : await M.Settings.findOne({ key: 'academic' }).lean();
        const rawAcadYear = (acadSetting && acadSetting.value && acadSetting.value.academicYear) || '2026-2027';
        const acadYear = normalizeYearRange(rawAcadYear);
        const m = acadYear.match(/^(\d{4})-(\d{4})$/);
        const startY = m ? parseInt(m[1], 10) : 2026;

        const batches = [
          {
            batchTrackId: `TR-BATCH-${String(startY).slice(-2)}${String(startY + 4).slice(-2)}`,
            batch: `${startY}-${startY + 4}`,
            currentYear: 'I',
            currentSem: 'I',
            regulation: '2025'
          },
          {
            batchTrackId: `TR-BATCH-${String(startY - 1).slice(-2)}${String(startY + 3).slice(-2)}`,
            batch: `${startY - 1}-${startY + 3}`,
            currentYear: 'II',
            currentSem: 'III',
            regulation: '2025'
          },
          {
            batchTrackId: `TR-BATCH-${String(startY - 2).slice(-2)}${String(startY + 2).slice(-2)}`,
            batch: `${startY - 2}-${startY + 2}`,
            currentYear: 'III',
            currentSem: 'V',
            regulation: '2021'
          },
          {
            batchTrackId: `TR-BATCH-${String(startY - 3).slice(-2)}${String(startY + 1).slice(-2)}`,
            batch: `${startY - 3}-${startY + 1}`,
            currentYear: 'IV',
            currentSem: 'VII',
            regulation: '2021'
          }
        ];

        // Also merge any existing batches from Class or Student collections
        const existingBatches = await Promise.all([
          M.Class.distinct('batch'),
          M.Student.distinct('batch')
        ]);
        const extraBatches = [...new Set([...(existingBatches[0] || []), ...(existingBatches[1] || [])].filter(Boolean))];
        extraBatches.forEach(eb => {
          const ebNorm = normalizeYearRange(eb);
          if (ebNorm && !batches.some(b => b.batch === ebNorm)) {
            const trackId = toBatchTrackId(ebNorm);
            batches.push({
              batchTrackId: trackId || `TR-BATCH-2529`,
              batch: ebNorm,
              currentYear: 'II',
              currentSem: 'III',
              regulation: '2025'
            });
          }
        });

        await M.Year.create({
          academicYear: acadYear,
          batches: batches,
          regulations: [
            { code: '2021', name: 'Regulation 2021', year: '2021', isDefault: false },
            { code: '2025', name: 'Regulation 2025', year: '2025', isDefault: true }
          ],
          semesterDates: [],
          createdBy: 'system',
          isCurrent: true
        });
        console.log(`   Academic Year seeded → ${acadYear} (${batches.length} batches)`);
      } else {
        // Ensure at least one academic year is flagged as isCurrent
        const currentYear = await M.Year.findOne({ isCurrent: true });
        if (!currentYear) {
          const latest = await M.Year.findOne().sort({ createdAt: -1 });
          if (latest) {
            latest.isCurrent = true;
            await latest.save();
          }
        }
      }
    } catch (e) {
      console.warn('   [WARNING] seedAcademicYear:', e.message);
    }
  }

async function backfillLeaveRequestIds() {
  try {
    const { getNextRequestId } = require('../utils/requestIds');
    const nullFacultyLeaves = await M.TeacherLeaveRequest.find({
      $or: [{ requestId: null }, { requestId: { $exists: false } }]
    });
    for (const doc of nullFacultyLeaves) {
      doc.requestId = await getNextRequestId('FL');
      await doc.save();
    }
  } catch (e) {
    console.warn('   [WARNING] backfillLeaveRequestIds:', e.message);
  }
}

/**
 * Safely initialize aggregated counts during server startup.
 * If the global singleton document does not exist, triggers and awaits recountAll('system_init')
 * so the singleton document is guaranteed to be saved and ready before user traffic arrives.
 */
async function initAggregatedCounts() {
  try {
    const existing = await M.AggregatedCount.findOne({ key: 'global' }).lean();
    if (!existing) {
      const { recountAll } = require('../services/countService');
      if (typeof recountAll === 'function') {
        await recountAll('system_init');
        console.log('   ✓ Aggregated counts initialized and saved (system_init)');
      }
    } else {
      const { getCounts } = require('../services/countService');
      if (typeof getCounts === 'function') {
        await getCounts();
      }
    }
  } catch (err) {
    console.warn('   [WARNING] Count auto-initialization failed:', err.message);
  }
}

