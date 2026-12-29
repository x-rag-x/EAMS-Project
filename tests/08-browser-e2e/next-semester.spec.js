'use strict';

// Semester change, phase 4: a coordinator prepares the timetable of the next semester on the Workspaces page.

const path = require('path');
const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

let server; let seed;
test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('nextSemester'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

const shot = async (page, name) => { if (!process.env.SHOTS) return; await page.waitForTimeout(3500); await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }); };
const long = ymd => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

async function open(page, who, address) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 1366, height: 768 });
  await signIn(page, who);
  await page.goto(`${server.baseUrl}${address}`);
  return errors;
}

test('the drafts of the next semester are started once, and carry its name and first day', async ({ page }) => {
  test.setTimeout(90000);
  const errors = await open(page, seed.cseCoordinator, '/timetable/workspaces');
  await page.locator('#btn-coming-semester').click({ timeout: 30000 });
  const dialog = page.locator('#tt-coming-modal');
  await expect(dialog.locator('.tt-hub-row')).toHaveCount(2);
  await expect(dialog).toContainText(`For Sem IV, from ${long(seed.start)}`);
  await shot(page, 'phase4-choose');
  await dialog.locator('.tt-hub-row', { hasText: 'Sem III' }).getByRole('button').click();
  await expect(page.locator('.tt-hub-draft:not(.is-skeleton)')).toContainText(`For Sem III, from ${long(seed.later)}`, { timeout: 20000 });
  await expect(page.locator('[data-page="publish"]')).toHaveText(/Submit to HoD/);
  await expect(page.locator('[data-page="publish"]')).toBeDisabled();
  await shot(page, 'phase4-workspace');

  // This class moves to year II with the semester: its draft has the periods of that year already
  const first = page.waitForResponse(r => /\/timetable\/section\//.test(r.url()) && /workspaceId=/.test(r.url()));
  await page.locator('.tt-hub-draft').click();
  expect((await (await first).json()).coming.timingSetCode).toBe('SET_2');
  await expect(page.locator('.tt-wm-matrix-hd')).toContainText(`For Sem III, from ${long(seed.later)}`, { timeout: 30000 });
  expect(await page.evaluate(name => window.resolveTimingSetForClass(name).code, seed.junior)).toBe('SET_2');
  await expect(page.locator('.tt-wm-matrix-hd')).toContainText('Year II');
  await shot(page, 'phase4-draft');
  expect(errors).toEqual([]);
});

test('a full draft goes to the HoD with the first day of the semester, which cannot be changed', async ({ page }) => {
  test.setTimeout(90000);
  const errors = await open(page, seed.itCoordinator, '/timetable/workspaces');
  const card = page.locator('.tt-workspace-card', { hasText: 'Upcoming' });
  await expect(card).toContainText(`For Sem IV, from ${long(seed.start)}`, { timeout: 30000 });
  await shot(page, 'phase4-list');
  await card.click();
  await page.locator('[data-page="publish"]').click({ timeout: 20000 });
  const push = page.locator('#tt-push-modal');
  await expect(push).toContainText('It cannot start on another day.', { timeout: 20000 });
  await expect(push.locator('.tt-pub-pills')).toBeHidden();
  const ok = push.locator('#tt-push-ok');
  await expect(ok).toBeEnabled({ timeout: 30000 });
  await shot(page, 'phase4-submit');
  const sent = page.waitForResponse(r => r.request().method() === 'POST' && /\/submit$/.test(r.url()));
  await ok.click();
  const res = await sent;
  expect(res.status(), await res.text()).toBeLessThan(300);
  await expect(push).toContainText('Sent to the HoD');
  expect(errors).toEqual([]);
});

test('an assignment made by hand in an earlier semester is copied into the running one', async ({ page }) => {
  test.setTimeout(90000);
  const errors = await open(page, seed.sudo, '/admin/classes');
  await page.waitForFunction(() => typeof window.openClassModal === 'function' && (window.DB?.get('classes') || []).length > 0, null, { timeout: 30000 });
  await page.evaluate(id => window.openClassModal(id, 'subjects'), seed.classId);
  const earlier = page.locator('#cm-earlier');
  await earlier.getByRole('button', { name: 'Show earlier semesters' }).click();
  await expect(earlier).toContainText('Library Hour');
  await expect(earlier.getByRole('button', { name: 'Copy to this semester' })).toHaveCount(1);
  await expect(earlier).toContainText('From the timetable');
  await shot(page, 'phase4-earlier');
  await earlier.getByRole('button', { name: 'Copy to this semester' }).click();
  await expect(page.locator('#cm-subjects-container tbody')).toContainText('Library Hour', { timeout: 15000 });
  expect(errors).toEqual([]);
});
