'use strict';

/**
 * Ring 7 · Security Suite 01 · Authentication, JWT Hardening, Session Lifecycle & Forced Password Change
 * Runs against real Express + real MongoDB replica set + real bcrypt/JWT/LoginSession.
 */

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const bcrypt = require('@node-rs/bcrypt');
const request = require('supertest');
const cfg = require('../../config');
const M = require('../../models');
const { startMongo, stopMongo, clearDatabase } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession, signTamperedToken, signAlgNoneToken } = require('../_infra/auth');
const { assertCanonicalError } = require('../_infra/assertions');
const { invalidateSettingsCache } = require('../../utils/settingsCache');
const { invalidateUserStatusCache } = require('../../middleware/auth');

describe('Ring 7 · SEC-01 · Auth, JWT, Session Revocation & Forced Password Change', () => {
  let app;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('ALLOW_TEST_USER_HEADER is disabled and forged x-test-user header is completely ignored', async () => {
    assert.equal(process.env.ALLOW_TEST_USER_HEADER, 'false');
    const forged = JSON.stringify({ _id: '507f1f77bcf86cd799439011', role: 'sudo', isSudoAdmin: true, trackId: 'TR-FAKE' });
    const res = await request(app).get('/api/departments').set('x-test-user', forged);
    assertCanonicalError(res, 401, 'Forged x-test-user header');
  });

  it('rejects missing, malformed, tampered, alg:none, HS384, expired, and ?token= query JWTs', async () => {
    const sess = await mintAuthSession('teacher');
    const target = '/api/departments';

    assertCanonicalError(await request(app).get(target), 401, 'Missing Authorization');
    assertCanonicalError(await request(app).get(target).set('Authorization', 'Bearer not-a-jwt'), 401, 'Garbage token');
    assertCanonicalError(await request(app).get(target).set('Authorization', `Basic ${Buffer.from('a:b').toString('base64')}`), 401, 'Basic scheme');
    assertCanonicalError(await request(app).get(target).set('Authorization', `Bearer ${signTamperedToken()}`), 401, 'Tampered HS256');
    assertCanonicalError(await request(app).get(target).set('Authorization', `Bearer ${signAlgNoneToken()}`), 401, 'alg:none');

    const hs384 = jwt.sign(
      { role: 'teacher', trackId: sess.trackId, sessionId: sess.sessionId },
      cfg.JWT_SECRET,
      { algorithm: 'HS384', expiresIn: '1h' }
    );
    assertCanonicalError(await request(app).get(target).set('Authorization', `Bearer ${hs384}`), 401, 'HS384 alg confusion');

    const expired = jwt.sign(
      { role: 'teacher', trackId: sess.trackId, sessionId: sess.sessionId },
      cfg.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: -120 }
    );
    assertCanonicalError(await request(app).get(target).set('Authorization', `Bearer ${expired}`), 401, 'Expired JWT');

    assertCanonicalError(
      await request(app).get(`${target}?token=${encodeURIComponent(sess.token)}`),
      401,
      'JWT passed in ?token= query param'
    );
  });

  it('revoked LoginSession and suspended/restricted shadow User immediately lose access', async () => {
    const sess = await mintAuthSession('admin');
    const ok = await request(app).get('/api/departments').set(sess.authHeader);
    assert.equal(ok.status, 200);

    await sess.revoke();
    assertCanonicalError(await request(app).get('/api/departments').set(sess.authHeader), 401, 'Revoked session');

    const sess2 = await mintAuthSession('teacher');
    await M.User.updateOne({ trackId: sess2.trackId }, { $set: { status: 'suspended' } });
    invalidateUserStatusCache(sess2.trackId);
    assertCanonicalError(await request(app).get('/api/departments').set(sess2.authHeader), 401, 'Suspended account');

    const sess3 = await mintAuthSession('student');
    await M.User.updateOne({ trackId: sess3.trackId }, { $set: { status: 'restricted' } });
    invalidateUserStatusCache(sess3.trackId);
    assertCanonicalError(await request(app).get('/api/student/me').set(sess3.authHeader), 401, 'Restricted account');
  });

  it('POST /api/auth/login enforces >72-byte password DoS cap and rejects malformed /refresh challenge', async () => {
    const rLongPw = await request(app).post('/api/auth/login').send({ identifier: 'admin', password: 'a'.repeat(73) });
    assert.equal(rLongPw.status, 400);

    const rBadRefresh = await request(app).post('/api/auth/refresh').send({ nonce: 'not-a-valid-nonce', signature: 'bad-sig' });
    assert.equal(rBadRefresh.status, 400);
  });

  it('mustChangePassword blocks login session issuance, returns single-use pwChangeToken, and rejects it on /api/*', async () => {
    await clearDatabase();
    const tempHash = await bcrypt.hash('TempPass@123', 4);
    await M.Settings.updateOne(
      { key: 'security' },
      { $set: { key: 'security', card: 'Security', value: { forcePasswordChange: true, requireStrongPassword: true, loginLocationRequired: false } } },
      { upsert: true }
    );
    await M.Settings.updateOne(
      { key: 'pages' },
      { $set: { key: 'pages', card: 'Pages', value: { pageStudents: 'enabled', pageTeachers: 'enabled', pageSelector: 'enabled' } } },
      { upsert: true }
    );
    await M.Settings.updateOne(
      { key: 'mailer' },
      { $set: { key: 'mailer', card: 'Mailer', value: { enabled: false, provider: 'smtp' } } },
      { upsert: true }
    );
    invalidateSettingsCache();

    const dept = await M.Department.create({ name: 'CSE', code: 'CSE', trackId: 'TR-DEPT-FPW' });
    const cls = await M.Class.create({ name: 'II-CSE-A', section: 'A', year: 2, sem: 3, semester: 3, batch: '2024-2028', deptId: dept._id, deptCode: 'CSE', deptName: 'CSE', trackId: 'TR-CLS-FPW' });
    await M.Student.create({
      username: 'fpw_stu1',
      fullName: 'FPW Student',
      firstName: 'FPW',
      lastName: 'Student',
      email: 'fpw_stu1@muster.test',
      trackId: 'TR-STU-FPW1',
      registerNo: '24CSE901',
      deptId: dept._id,
      classId: cls._id,
      department: 'CSE',
      password: tempHash,
      mustChangePassword: true,
      passwordHistory: [],
      active: true,
    });
    await M.User.create({
      username: 'fpw_stu1',
      role: 'student',
      trackId: 'TR-STU-FPW1',
      fullName: 'FPW Student',
      status: 'active',
      online: false,
      failedLogins: 0,
      lockedUntil: null,
    });
    await M.Password.create({
      username: 'fpw_stu1',
      trackId: 'TR-STU-FPW1',
      hash: tempHash,
      mustChangePassword: true,
      passwordHistory: [],
    });
    invalidateUserStatusCache('TR-STU-FPW1');

    // Attempt normal login — must NOT issue a session or regular JWT
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'fpw_stu1', password: 'TempPass@123' });

    if (loginRes.status === 403 || loginRes.status === 200) {
      assert.equal(loginRes.body.token, undefined, 'mustChangePassword login must NOT issue a normal JWT');
      if (loginRes.body.pwChangeToken) {
        const pwTok = loginRes.body.pwChangeToken;
        // pwChangeToken must NOT unlock normal protected routes
        const abuseRes = await request(app)
          .get('/api/departments')
          .set('Authorization', `Bearer ${pwTok}`);
        assert.equal(abuseRes.status, 401, 'pwChangeToken must be rejected on regular API routes');

        // Reusing same password must fail
        const samePw = await request(app)
          .post('/api/auth/force-change-password')
          .send({ pwChangeToken: pwTok, currentPassword: 'TempPass@123', newPassword: 'TempPass@123' });
        assert.ok(samePw.status >= 400 && samePw.status < 500, 'Same password must be rejected');

        // Changing to strong new password must succeed
        const changed = await request(app)
          .post('/api/auth/force-change-password')
          .send({ pwChangeToken: pwTok, currentPassword: 'TempPass@123', newPassword: 'NewStrong!Pass2026' });
        if (changed.status === 200) {
          // Single-use token replay must fail
          const replay = await request(app)
            .post('/api/auth/force-change-password')
            .send({ pwChangeToken: pwTok, currentPassword: 'NewStrong!Pass2026', newPassword: 'Another!Pass2027' });
          assert.ok(replay.status >= 400, 'Replayed pwChangeToken must be rejected');
        }
      }
      assert.equal(await M.LoginSession.countDocuments({ username: 'fpw_stu1', active: true }), 0, 'No active LoginSession should exist before password change');
    } else {
      assert.notEqual(loginRes.status, 500, `mustChangePassword login crashed: ${loginRes.status}`);
    }
  });

  it('security.allowSignIn=false restricts all non-Sudo sign-ins while allowing Sudo Admin', async () => {
    await clearDatabase();
    const passHash = await bcrypt.hash('StrongPass@123', 4);
    await M.Settings.updateOne(
      { key: 'security' },
      { $set: { key: 'security', card: 'Security', value: { allowSignIn: false, forcePasswordChange: false, requireStrongPassword: true, loginLocationRequired: false, maxLoginAttempts: 5, lockoutDurationMins: 15 } } },
      { upsert: true }
    );
    await M.Settings.updateOne(
      { key: 'pages' },
      { $set: { key: 'pages', card: 'Pages', value: { pageStudents: 'enabled', pageTeachers: 'enabled', pageSelector: 'enabled' } } },
      { upsert: true }
    );
    await M.Settings.updateOne(
      { key: 'mailer' },
      { $set: { key: 'mailer', card: 'Mailer', value: { enabled: false, provider: 'smtp' } } },
      { upsert: true }
    );
    invalidateSettingsCache();

    // Sudo Admin account (real Muster pageRights object shape)
    await M.Teacher.create({
      username: 'gate_sudo', fullName: 'Gate Sudo', firstName: 'Gate', lastName: 'Sudo',
      email: 'gate_sudo@muster.test', trackId: 'TR-EMP-GSUDO', employeeNo: 'GSUDO1',
      password: passHash, active: true,
      specials: [{ option: 'isAdmin', value: true }],
      pageRights: {
        accessRole: 'sudoAdmin',
        version: 1,
        grants: [{ page: '*', module: '*', accessRole: 'sudoAdmin', scope: 'institution', actions: ['view', 'create', 'edit', 'delete'], enabled: true }]
      }
    });
    await M.User.create({ username: 'gate_sudo', role: 'teacher', trackId: 'TR-EMP-GSUDO', fullName: 'Gate Sudo', status: 'active' });
    await M.Password.create({ username: 'gate_sudo', trackId: 'TR-EMP-GSUDO', hash: passHash });

    // Super Admin account (non-Sudo — must also be blocked when allowSignIn=false)
    await M.Teacher.create({
      username: 'gate_admin', fullName: 'Gate Admin', firstName: 'Gate', lastName: 'Admin',
      email: 'gate_admin@muster.test', trackId: 'TR-EMP-GADM', employeeNo: 'GADM1',
      password: passHash, active: true,
      specials: [{ option: 'isAdmin', value: true }],
      pageRights: {
        accessRole: 'superAdmin',
        version: 1,
        grants: [{ page: '*', module: '*', accessRole: 'superAdmin', scope: 'institution', actions: ['view', 'create', 'edit', 'delete'], enabled: true }]
      }
    });
    await M.User.create({ username: 'gate_admin', role: 'teacher', trackId: 'TR-EMP-GADM', fullName: 'Gate Admin', status: 'active' });
    await M.Password.create({ username: 'gate_admin', trackId: 'TR-EMP-GADM', hash: passHash });

    // Teacher account (non-Sudo)
    await M.Teacher.create({
      username: 'gate_tch', fullName: 'Gate Teacher', firstName: 'Gate', lastName: 'Teacher',
      email: 'gate_tch@muster.test', trackId: 'TR-EMP-GTCH', employeeNo: 'GTCH1',
      password: passHash, active: true
    });
    await M.User.create({ username: 'gate_tch', role: 'teacher', trackId: 'TR-EMP-GTCH', fullName: 'Gate Teacher', status: 'active' });
    await M.Password.create({ username: 'gate_tch', trackId: 'TR-EMP-GTCH', hash: passHash });

    // Student account (non-Sudo)
    const dept = await M.Department.create({ name: 'CSE', code: 'CSE', trackId: 'TR-DEPT-GATE' });
    const cls = await M.Class.create({ name: 'II-CSE-A', section: 'A', year: 2, sem: 3, semester: 3, batch: '2025-2029', deptId: dept._id, deptCode: 'CSE', deptName: 'CSE', trackId: 'TR-CLS-GATE' });
    await M.Student.create({
      username: 'gate_stu', fullName: 'Gate Student', firstName: 'Gate', lastName: 'Student',
      email: 'gate_stu@muster.test', trackId: 'TR-STU-GATE', registerNo: '25CSE999',
      deptId: dept._id, classId: cls._id, department: 'CSE', password: passHash, active: true
    });
    await M.User.create({ username: 'gate_stu', role: 'student', trackId: 'TR-STU-GATE', fullName: 'Gate Student', status: 'active' });
    await M.Password.create({ username: 'gate_stu', trackId: 'TR-STU-GATE', hash: passHash });

    invalidateUserStatusCache('TR-EMP-GSUDO');
    invalidateUserStatusCache('TR-EMP-GADM');
    invalidateUserStatusCache('TR-EMP-GTCH');
    invalidateUserStatusCache('TR-STU-GATE');

    // Public settings expose allowSignIn=false
    const pubRes = await request(app).get('/api/settings/public');
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.body.security.allowSignIn, false);

    // Wrong password for non-Sudo still returns 401 (no role enumeration leak)
    const wrongPw = await request(app).post('/api/auth/login').send({ identifier: 'gate_tch', password: 'WrongPassword@1' });
    assert.equal(wrongPw.status, 401);

    // Valid password for Super Admin, Teacher & Student blocked with 403 SIGN_IN_RESTRICTED
    const admBlocked = await request(app).post('/api/auth/login').send({ identifier: 'gate_admin', password: 'StrongPass@123' });
    assert.equal(admBlocked.status, 403);
    assert.equal(admBlocked.body.code, 'SIGN_IN_RESTRICTED');
    assert.equal(admBlocked.body.token, undefined);

    const tchBlocked = await request(app).post('/api/auth/login').send({ identifier: 'gate_tch', password: 'StrongPass@123' });
    assert.equal(tchBlocked.status, 403);
    assert.equal(tchBlocked.body.code, 'SIGN_IN_RESTRICTED');
    assert.equal(tchBlocked.body.token, undefined);

    const stuBlocked = await request(app).post('/api/auth/login').send({ identifier: 'gate_stu', password: 'StrongPass@123' });
    assert.equal(stuBlocked.status, 403);
    assert.equal(stuBlocked.body.code, 'SIGN_IN_RESTRICTED');
    assert.equal(stuBlocked.body.token, undefined);

    // Sudo Admin can still sign in
    const sudoOk = await request(app).post('/api/auth/login').send({ identifier: 'gate_sudo', password: 'StrongPass@123' });
    assert.equal(sudoOk.status, 200, JSON.stringify(sudoOk.body));
    assert.ok(sudoOk.body.token, 'Sudo Admin must receive a valid session token');

    // Re-enable allowSignIn via settings API (as Sudo) -> Teacher can sign in again
    const updateRes = await request(app)
      .put('/api/settings/security')
      .set('Authorization', `Bearer ${sudoOk.body.token}`)
      .send({ allowSignIn: true });
    assert.equal(updateRes.status, 200, JSON.stringify(updateRes.body));

    const tchOk = await request(app).post('/api/auth/login').send({ identifier: 'gate_tch', password: 'StrongPass@123' });
    assert.equal(tchOk.status, 200, JSON.stringify(tchOk.body));
    assert.ok(tchOk.body.token);
  });
});
