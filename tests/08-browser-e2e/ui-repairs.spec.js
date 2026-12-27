'use strict';

// MUSTER_UI_PLAN.md, phase 1: each screen that was broken in 3.11, opened in the browser as the person who uses it.

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

let server;
let seed;

test.beforeAll(async () => { server = await startSeededServer('uiRepairs'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

/** Opens an address signed in, and collects script errors and refused requests. */
async function open(page, who, address) {
  const log = { errors: [], refused: [] };
  page.on('pageerror', (e) => log.errors.push(e.message));
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() === 400) log.refused.push(r.url().replace(server.baseUrl, '')); });
  await signIn(page, who);
  await page.goto(server.baseUrl + address);
  return log;
}
const colorOf = (locator, property) => locator.evaluate((el, p) => getComputedStyle(el)[p], property);
const WHITE = 'rgb(255, 255, 255)';

test('1.1 the attendance roster and registry list the students of a class with a track id', async ({ page }) => {
  const log = await open(page, seed.teacher, '/teacher/roster');
  await expect(page.locator('#pg-roster')).toContainText('Bharath S', { timeout: 20000 });
  await page.goto(`${server.baseUrl}/teacher/registry/roster`);
  await expect(page.locator('#pg-registry')).toContainText('Bharath S', { timeout: 20000 });
  expect(log.refused).toEqual([]);
});

test('1.2 the roster side panel shows the subject name, not its track id', async ({ page }) => {
  await open(page, seed.teacher, '/teacher/roster');
  await expect(page.locator('#pg-roster')).toContainText('Asha K', { timeout: 20000 });
  await page.evaluate((id) => window.openStudentDrawer(id), seed.asha);
  const panel = page.locator('#roster-drawer-content');
  await expect(panel).toContainText('Period 1');
  await expect(panel).toContainText('Data Structures');
  await expect(panel).not.toContainText('TR-SUB');
});

test('1.3 Manage keeps Save for a Sudo Admin who signed in from a link', async ({ page }) => {
  await open(page, seed.sudo, '/manage/calendar');
  await page.waitForFunction(() => sessionStorage.getItem('eams_access'), null, { timeout: 20000 });
  await page.waitForTimeout(500);
  await expect(page.locator('button[onclick*="saveCalendarMonth"]').first()).toBeVisible();
});

test('1.3 Manage still hides Save from a person who may only view', async ({ page }) => {
  await open(page, seed.viewer, '/manage/calendar');
  await page.waitForFunction(() => sessionStorage.getItem('eams_access'), null, { timeout: 20000 });
  await expect(page.locator('#pg-calendar')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('button[onclick*="saveCalendarMonth"]').first()).toBeHidden();
});

test('1.4 Save / Publish: the checks have room to read and the chosen date is visible', async ({ page }) => {
  await open(page, seed.coordinator, '/timetable/dashboard');
  await page.waitForFunction(() => typeof _masterData !== 'undefined' && (_masterData.classes || []).length > 0, null, { timeout: 20000 }); // eslint-disable-line no-undef
  await page.evaluate((id) => {
    state.filterSection = 'II CSE A'; state.entries = [{}]; state.devWorkspaceId = id; // eslint-disable-line no-undef
    window.openSavePublishModal();
  }, seed.workspaceId);
  const popup = page.locator('#save-publish-modal');
  const checks = popup.locator('.tt-pub-rd');
  await expect(checks).toContainText(/clash/i, { timeout: 20000 });
  const [column, panel] = [await popup.locator('.tt-pub-bd').boundingBox(), await checks.boundingBox()];
  expect(panel.width).toBeGreaterThan(column.width - 4);
  expect(await colorOf(checks, 'position')).toBe('static');
  const chosen = popup.locator('.tt-pub-pill.on');
  await expect(chosen).toBeVisible();
  expect(await colorOf(chosen, 'backgroundColor')).toBe('rgb(29, 27, 58)');
  expect(await colorOf(chosen, 'color')).toBe(WHITE);
  const row = checks.locator('.tt-pub-ck > button').first();
  expect(await colorOf(row, 'backgroundColor'), 'a check row is not a grey browser button').toBe('rgba(0, 0, 0, 0)');
  expect(await colorOf(row, 'fontFamily')).toMatch(/^"?Poppins/);
});

test('1.5 the maintenance window popup shows its main button and icons', async ({ page }) => {
  await open(page, seed.sudo, '/control/overview');
  await page.waitForFunction(() => typeof window.openModal === 'function', null, { timeout: 20000 });
  await page.evaluate(() => window.openModal('maint-expiry-modal'));
  const main = page.locator('#exp-disable-btn');
  await expect(main).toBeVisible();
  expect(await colorOf(main, 'backgroundColor')).toBe('rgb(27, 94, 32)');
  expect(await colorOf(main, 'fontFamily')).toMatch(/^"?Poppins/);
  for (const icon of ['#maint-expiry-modal .mt-exp-ic svg', '#exp-disable-btn svg']) {
    expect(await colorOf(page.locator(icon), 'fill'), icon).toBe('none');
    expect(await colorOf(page.locator(icon), 'stroke'), icon).not.toBe('none');
  }
});

test('1.6 Rooms: Broadcast Notice opens, lists the blocks, sends and closes', async ({ page }) => {
  const log = await open(page, seed.sudo, '/rooms/boards');
  await expect(page.locator('#tab-view-boards')).toContainText('Board LH-204', { timeout: 20000 });
  await page.locator('button[onclick="openBoardBroadcastModal()"]').click();
  const popup = page.locator('#modal-board-broadcast');
  await expect(popup).toBeVisible();
  await expect(popup).toHaveCSS('opacity', '1');
  await popup.locator('#bc-board-scope').selectOption('building');
  await expect(popup.locator('#bc-board-building')).toBeVisible();
  await expect(popup.locator('#bc-board-building option')).toHaveText(['Main Block']);
  await popup.locator('#bc-board-message').fill('Assembly at 10');
  const sent = page.waitForResponse((r) => r.url().endsWith('/boards/broadcast'));
  await popup.getByRole('button', { name: 'Push to Boards' }).click();
  expect((await sent).status()).toBe(200);
  await expect(popup).toBeHidden();
  expect(log.errors).toEqual([]);
});

test('1.7 Trust & Devices: the requests and the sharing cases load', async ({ page }) => {
  const log = await open(page, seed.sudo, '/admin/trust/queues');
  const requests = page.locator('#trust-queues-tbody');
  await expect(requests).toContainText('RR-0001', { timeout: 20000 });
  await page.locator('#trust-queue-filter-status').selectOption('PENDING_ADVISOR');
  await expect(requests).toContainText('RR-0002');
  const cases = page.locator('#trust-cases-tbody');
  await expect(cases).toContainText('DSC-TEST1');
  await expect(cases).toContainText('Same app install');
  await expect(cases).toContainText('Same network address');
  await expect(cases).not.toContainText('Same class session'); // that signal has no value
  await page.evaluate(() => window.openDeviceShareCaseDrawer('DSC-TEST1'));
  await expect(page.locator('#admin-case-body')).toContainText('Same app install');
  expect(log.errors).toEqual([]);
  expect(log.refused).toEqual([]);
});

test('1.8 Rooms: Exam Hall Shifts opens on the requests that wait for an answer', async ({ page }) => {
  const log = await open(page, seed.sudo, '/rooms/hall-shifts');
  const rows = page.locator('#tbody-hall-shifts');
  await expect(rows).toContainText('II CSE A', { timeout: 20000 });
  await expect(rows.getByRole('button', { name: 'Accept' })).toBeVisible();
  await expect(page.locator('#hs-status-filter option:checked')).toHaveText('Open');
  for (const value of await page.locator('#hs-status-filter option').evaluateAll((all) => all.map((o) => o.value))) {
    await page.locator('#hs-status-filter').selectOption(value);
  }
  await page.waitForTimeout(400);
  expect(log.refused).toEqual([]);
});

for (const width of [1366, 390]) {
  test(`1.9 Shared Timetables has its header across the top at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 768 });
    await open(page, seed.teacher, '/timetable/share');
    const header = page.locator('.ts-topbar');
    await expect(header).toBeVisible({ timeout: 20000 });
    const box = await header.boundingBox();
    expect(Math.round(box.width)).toBe(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test('1.10 the smart board popup shows only what the server knows', async ({ page }) => {
  await open(page, seed.sudo, '/rooms/boards');
  await expect(page.locator('#tab-view-boards')).toContainText('Board LH-204', { timeout: 20000 });
  const popup = page.locator('#modal-board-logs');
  await page.evaluate((id) => window.openBoardLogsModal(id), seed.boards.reported);
  await expect(popup).toContainText('10.20.30.40');
  await expect(popup).toContainText('5.1.0');
  await expect(popup).not.toContainText(/12 ?ms|99\.8%|1920x1080/);
  await page.evaluate((id) => window.openBoardLogsModal(id), seed.boards.silent);
  await expect(popup).toContainText('Not recorded');
  await expect(popup).toContainText('No board activity recorded yet');
  await expect(popup).not.toContainText(/192\.168\.10\.15|v2\.4\.1|12 ?ms|99\.8%/);
});

test('1.11 an on-duty request names its event, college and dates', async ({ page }) => {
  await open(page, seed.teacher, '/teacher/approvals/od');
  const card = page.locator('.appr-card').first();
  await expect(card).toContainText('Smart India Hackathon', { timeout: 20000 });
  await expect(card).toContainText('Anna University');
  await expect(card).toContainText(/11 (Jan )?to 12 Jan/);
  await expect(card).not.toContainText('On-Duty Authorization Request');
});

test('1.12 Group OD: a student finds team members from the third letter', async ({ page }) => {
  const log = await open(page, seed.student, '/student/requests/od');
  const invitation = page.locator('#sx-o-invites .sx-inv', { hasText: 'Robotics Meet' });
  await expect(invitation).toContainText('Anu Raman', { timeout: 20000 });
  await expect(invitation, 'the note is shown as text').toContainText('Add <b>four</b> members');
  await invitation.getByRole('button').click();
  const popup = page.locator('#modal-student-group-od');
  await expect(popup.locator('#st-god-event-name')).toHaveValue('Robotics Meet');
  await expect(popup).toContainText('Type 3 letters of a name or register number');
  await popup.locator('#st-god-member-search').pressSequentially('Bh');
  await page.waitForTimeout(500);
  await popup.locator('#st-god-member-search').pressSequentially('ar');
  await expect(popup.locator('#st-god-member-search')).toHaveValue('Bhar');
  await expect(popup.locator('#st-god-member-select option', { hasText: 'Bharath S' })).toHaveCount(1, { timeout: 10000 });
  await popup.locator('#st-god-member-select').selectOption({ index: 1 });
  await expect(popup.locator('#st-god-member-chips')).toContainText('Bharath S');
  expect(log.refused).toEqual([]);
});

for (const [screen, size] of [['a computer', { width: 1366, height: 768 }], ['a phone', { width: 390, height: 844 }]]) {
  test(`Group OD: an invited student opens the OD tab on ${screen}, fills the team and sends it`, async ({ page }) => {
    await page.setViewportSize(size);
    const sent = await page.request.post(`${server.baseUrl}/api/od/group-invite`, {
      headers: { Authorization: `Bearer ${seed.teacher.token}` }, data: { teamHeadTrackId: seed.student.user.trackId, eventName: `Kite Fest ${size.width}` },
    });
    expect(sent.ok(), await sent.text()).toBe(true);
    const id = (await sent.json()).invite.inviteId;
    const log = await open(page, seed.student, '/student/requests/leave');
    await expect(page.locator('label[for=m2]'), 'the tab says how many invitations wait').toContainText(/[1-9]/, { timeout: 20000 });
    await page.locator('label[for=m2]').click();
    const invitation = page.locator(`#sx-o-invites .sx-inv[data-id="${id}"]`);
    await invitation.getByRole('button').click();
    const popup = page.locator('#modal-student-group-od');
    await popup.locator('#st-god-start-date').fill('2027-02-10');
    await popup.locator('#st-god-end-date').fill('2027-02-11');
    await popup.locator('#st-god-member-search').pressSequentially('Bhar');
    await expect(popup.locator('#st-god-member-select option', { hasText: 'Bharath S' })).toHaveCount(1);
    await popup.locator('#st-god-member-select').selectOption({ index: 1 });
    await popup.locator('[data-action="submit-student-group-od"]').click();
    await expect(popup).toBeHidden({ timeout: 10000 });
    await expect(invitation).toContainText('Sent to Anu Raman');
    await expect(invitation.getByRole('button')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    expect(log.refused).toEqual([]);
  });
}

test('1.12 Group OD: a teacher finds the team head and the members from the third letter', async ({ page }) => {
  const log = await open(page, seed.teacher, '/teacher/approvals/od');
  await expect(page.locator('.appr-card').first()).toBeVisible({ timeout: 20000 });
  await page.evaluate(() => window.openFacultyGroupODModal());
  const popup = page.locator('#m-faculty-group-od');
  await expect(popup).toContainText('Type 3 letters of a name or register number');
  for (const list of ['#god-head-select', '#god-member-select']) expect(await popup.locator(list).evaluate((el) => el.size), `${list} opens as a normal list`).toBeLessThan(2);
  await popup.locator('#god-head-search').pressSequentially('Asha');
  await popup.locator('#god-head-select').selectOption({ label: await popup.locator('#god-head-select option', { hasText: 'Asha K' }).textContent() });
  await expect(popup.locator('#god-head-name')).toContainText('Asha K');
  await popup.locator('#tab-god-direct').click();
  await popup.locator('#god-member-search').pressSequentially('Chan');
  await popup.locator('#god-member-select').selectOption({ label: await popup.locator('#god-member-select option', { hasText: 'Chandru M' }).textContent() });
  await expect(popup.locator('#god-members-chips')).toContainText('Chandru M');
  expect(log.refused).toEqual([]);
});

test('1.13 the Device Verification link shows its tab, highlighted', async ({ page }) => {
  await open(page, seed.teacher, '/teacher/approvals/devices');
  const tab = page.locator('#appr-tab-devices');
  await expect(tab).toBeVisible({ timeout: 20000 });
  await expect(tab).toHaveClass(/\bact\b/);
  await expect(page.locator('#appr-tabs-bar .appr-tab-btn:visible')).toHaveCount(3);
  await expect.poll(async () => { // the moving highlight sits under the tab
    const [mark, box] = [await page.locator('#appr-tab-ind').boundingBox(), await tab.boundingBox()];
    return Math.abs((mark.x + mark.width / 2) - (box.x + box.width / 2)) < 6;
  }).toBe(true);
});

test('1.14 /timetable/classes opens the class view', async ({ page }) => {
  await open(page, seed.sudo, '/timetable/classes');
  await expect.poll(() => page.evaluate(() => state.view), { timeout: 20000 }).toBe('grid'); // eslint-disable-line no-undef
  expect(new URL(page.url()).pathname).toBe('/timetable/grid');
});

test('1.14 a student announcement sits under the top bar', async ({ page }) => {
  await page.route('**/api/settings/live-broadcasts*', (route) => route.fulfill({ json: { ok: true, items: [{ id: 'b1', message: 'Library closes at 5', category: 'announcement', targetRoles: ['all'] }] } }));
  await open(page, seed.student, '/student');
  const banner = page.locator('#muster-global-broadcast-banner');
  await expect(banner).toContainText('Library closes at 5', { timeout: 20000 });
  await expect.poll(async () => { // it slides in
    const [bar, note] = [await page.locator('.main > header.top').boundingBox(), await banner.boundingBox()];
    return note.y - (bar.y + bar.height);
  }).toBeGreaterThanOrEqual(-1);
});
