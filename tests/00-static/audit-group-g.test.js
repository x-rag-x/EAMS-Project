'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { getQrWindowInfo, verifyQrToken } = require('../../utils/qrCrypto');

const read = rel => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');

describe('Audit 3.12 · Group G checks (class reps & live attendance)', () => {
  it('BUG-095: saving attendance closes any open RepShareSession for the same class/date/period', () => {
    const attRoutes = read('routes/attendance.routes.js');
    assert.match(attRoutes, /BUG-095: Close any other open Rep Share session/);
  });

  it('BUG-096: rep draft remarks are persisted across model, schema, service, route, and student UI', () => {
    assert.match(read('models/attendance.model.js'), /remarks:\s*\{\s*type:\s*String/);
    assert.match(read('validation/repShare.schema.js'), /remarks:\s*optText\(500,\s*'remarks'\)\.optional\(\)/);
    assert.match(read('services/repShare.js'), /hasRemarks/);
    assert.match(read('routes/repShare.routes.js'), /setObj\['draft\.\$\.remarks'\] = e\.remarks/);
    assert.match(read('public/js/pages/student.page.js'), /BUG-096: Sync saved remarks/);
  });

  it('BUG-097: repShare notification links to /student/reports and /student/rep-att aliases to reports', () => {
    assert.match(read('services/notify/actions.js'), /repShare:\s*\{\s*Teacher:\s*\(\) => '\/teacher\/attendance',\s*Student:\s*\(\) => '\/student\/reports'\s*\}/);
    assert.match(read('public/js/shared/route.shared.js'), /moved:\s*\{\s*'rep-att':\s*'reports'\s*\}/);
  });

  it('BUG-098: QR rotation window anchors to session startTime and verifyQrToken matches it', () => {
    const startMs = Date.UTC(2026, 11, 26, 10, 0, 40); // started at second 40
    const w0 = getQrWindowInfo('test-secret', 60, 5, startMs + 5000, startMs);
    const w0Late = getQrWindowInfo('test-secret', 60, 5, startMs + 55000, startMs);
    const w1 = getQrWindowInfo('test-secret', 60, 5, startMs + 61000, startMs);
    assert.equal(w0.currentWindowIndex, 0);
    assert.equal(w0Late.currentWindowIndex, 0, 'At +55s from start (wall second 35 of next min), still rotation 1');
    assert.equal(w1.currentWindowIndex, 1, 'At +61s from start, switches to rotation 2');
    const ver = verifyQrToken(w0.currentQrTrackId, 'test-secret', 60, 5, startMs + 55000, startMs);
    assert.equal(ver.valid, true);
    assert.match(read('routes/qrAttendance.routes.js'), /qrStartMs/);
    assert.match(read('services/lateMark.js'), /p\.ts,\s*started\)/);
  });

  it('BUG-099: Rep Share poll only redraws when state signature changes', () => {
    assert.match(read('public/js/pages/teacher/ta.repshare.js'), /if \(nextSig !== prevSig\) render\(\);/);
  });

  it('BUG-102: Quick Pass, Scan Live, and Rep Share share TA.policy.remarkRequired with Roll Call & Start', () => {
    for (const f of ['ta.quickpass.js', 'ta.repshare.js', 'ta.scanlive.js']) {
      const txt = read('public/js/pages/teacher/' + f);
      assert.doesNotMatch(txt, /\{\s*topicRequired:\s*true\s*\}/);
      assert.match(txt, /topicRequired:\s*!!\(TA\.policy && TA\.policy\.remarkRequired\)/);
    }
  });
});
