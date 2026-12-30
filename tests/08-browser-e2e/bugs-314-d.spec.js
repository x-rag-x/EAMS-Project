'use strict';

// The bugs that 3.13 left open, group D: logs, boards, settings and tools.

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

let server; let seed;
test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('bugs314'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

async function open(page, who, address) {
  await page.clock.install({ time: new Date(seed.now) });
  await signIn(page, seed[who]);
  await page.goto(server.baseUrl + address);
}
const call = async (who, method, path, body) => (await fetch(server.baseUrl + path, { method, headers: { Authorization: `Bearer ${seed[who].token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();

test('BUG-018 the cards of System Logs show the counters, also after a click in the menu', async ({ page }) => {
  await open(page, 'sudo', '/logs');
  await expect(page.locator('#badge-teacher-count')).toHaveText(/^[1-9]\d*$/);
  await expect(page.locator('#status-cards-container')).toContainText(/[1-9]\d*\s*Total Audit Logs/);
  const entry = page.locator('.sb-item[data-section="teacher"]');
  await entry.click();
  await expect(entry.locator('#badge-teacher-count')).toHaveText(/^[1-9]\d*$/);
  await expect(entry).toContainText('Teacher');
});

test('BUG-041 the facility audit trail lists a change of a room', async ({ page }) => {
  const rooms = await call('sudo', 'GET', '/api/timetable/rooms');
  const room = (rooms.data || rooms)[0];
  const answer = await call('sudo', 'PUT', `/api/timetable/rooms/${room._id}`, { capacity: 61 });
  expect(answer.error, JSON.stringify(answer)).toBeUndefined();
  await open(page, 'sudo', '/rooms/audit');
  const row = page.locator('#tbody-audit-logs tr, table:visible tbody tr').first();
  await expect(row).toContainText(/AUD-\d{2}-\d{6}/);
  await expect(row).toContainText('Room Capacity Changed');
  await expect(row).toContainText('Test sudo');
});

test('BUG-027 a board without a signal is offline in the warning, the table and its log', async ({ page }) => {
  await open(page, 'sudo', '/rooms/boards');
  await expect(page.locator('#boards-stale-alert-text')).toContainText('LH-39 Display');
  const row = (name) => page.locator('#tbody-boards-list tr').filter({ hasText: name });
  await expect(row('LH-39 Display')).toContainText('Offline');
  await expect(row('LH-39 Display')).not.toContainText('Online');
  await expect(row('LH-40 Display')).toContainText('Never connected');
  await row('LH-39 Display').getByRole('button', { name: 'Logs' }).click();
  await expect(page.locator('#board-logs-metrics')).toContainText('Offline');
});

test('BUG-119 a board that never sent a signal is "Never connected", one that waits for approval is not listed', async ({ page }) => {
  await open(page, 'hod', '/timetable/dashboard');
  const body = page.locator('body');
  await expect(body).toContainText('Never connected.');
  await expect(body).toContainText('No heartbeat received in 120 minutes.');
  await expect(body).not.toContainText(/received in \d{6,} minutes/);
  const cockpit = await call('hod', 'GET', '/api/timetable/dashboard-cockpit');
  expect(JSON.stringify(cockpit)).not.toContain('SB-31403');
});

test('BUG-042 Settings shows the backup plan of Control, and Control says when no copy is kept', async ({ page }) => {
  await call('sudo', 'PUT', '/api/system/backup/schedule', { time: '03:30', keepLast: 30 });
  await open(page, 'sudo', '/settings');
  await expect(page.locator('#drive-plan-when')).toHaveText('Every day at 03:30');
  await page.evaluate(() => window.nav('driveSync'));
  await expect(page.locator('#drive-plan-keep')).toHaveText('Nothing, because storing is off');
  // The link on this page leads to the plan
  await page.goto(server.baseUrl + await page.locator('#pg-driveSync a').filter({ hasText: 'Backups' }).getAttribute('href'));
  await expect(page.locator('#ds-sched-drive-warn')).not.toHaveAttribute('hidden', '');
  await expect(page.locator('#ds-sched-time')).toHaveValue('03:30');

  await page.goto(`${server.baseUrl}/settings`);
  await expect(page.locator('#drive-plan-when')).toHaveText('Every day at 03:30');
  await page.evaluate(() => window.nav('driveSync'));
  await page.locator('.toggle').filter({ has: page.locator('#drive-sync-backups') }).click();
  await expect(page.locator('#drive-plan-keep')).toHaveText('The last 30 backups');
});

test('BUG-070 a refused value says why, under its field, until it is right', async ({ page }) => {
  await open(page, 'sudo', '/settings');
  await expect(page.locator('#drive-plan-when')).not.toHaveText('–');
  for (const [tab, id, wrong, right, why] of [['academic', '#acad-minatt', '150', '80', 'This cannot be more than 100'], ['teachers', '#tch-leave-quota', '-5', '12', 'This cannot be less than 0']]) {
    await page.evaluate((t) => window.nav(t), tab);
    const field = page.locator('.form-group').filter({ has: page.locator(id) });
    await page.locator(id).fill(wrong);
    await page.locator(id).blur();
    await expect(field.locator('.eams-field-error')).toHaveText(why, { timeout: 15000 });
    await page.locator(id).fill(right);
    await page.locator(id).blur();
    await expect(field.locator('.eams-field-error')).toHaveCount(0, { timeout: 15000 });
  }
});

test('BUG-088 the tools and the approvals name the same number of changes', async ({ page }) => {
  const overview = await call('hod', 'GET', '/api/controller/timetable-overview');
  expect(overview.pendingCommitCount, JSON.stringify(overview)).toBe(1);
  await open(page, 'hod', '/hod/management/tools');
  await expect(page.locator('body')).toContainText('1 change is waiting');
});
