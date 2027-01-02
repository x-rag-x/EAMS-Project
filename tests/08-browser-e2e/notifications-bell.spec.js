'use strict';

// The bell and the way back: every profile menu lists Notifications, the open page turns the bell green, and the bell and
// the Back button lead to the address the person came from.

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

const GREEN = 'rgb(232, 245, 233)';
const PORTALS = [
  { who: 'sudo', from: '/admin/department', page: '/admin/notifications' },
  { who: 'teacher', from: '/teacher/schedule/week', page: '/teacher/notifications' },
  { who: 'student', from: '/student/attendance', page: '/student/notifications' },
  { who: 'hod', from: '/controller/inbox', page: '/controller/notifications' },
  { who: 'sudo', from: '/timetable/dashboard', page: '/timetable/notifications' },
];
const NO_SCREEN = ['home', 'control', 'logs', 'settings', 'rooms', 'manage', 'export', 'bulk'];

let server;
let seed;
test.beforeAll(async () => { server = await startSeededServer('phoneFit'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

/** Opens an address as this person and waits until the page has settled on its own address. */
async function arrive(page, who, address) {
  await page.addLocatorHandler(page.locator('#m-live-slot.open'), () => page.evaluate(() => window.LiveSlotPrompt && window.LiveSlotPrompt.close('dismiss')));
  await signIn(page, seed[who]);
  await page.goto(server.baseUrl + address, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (location.pathname.startsWith('/timetable')
    ? typeof _masterData !== 'undefined' && (_masterData.classes || []).length > 0 // eslint-disable-line no-undef
    : window.MusterRouter && window.MusterRouter.now()), null, { timeout: 30000 });
  await page.waitForTimeout(300);
}

const pathOf = (page) => new URL(page.url()).pathname.replace(/^\/hod\//, '/controller/');

for (const p of PORTALS) {
  test(`${p.page}: the bell opens it, turns green, and leads back`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await arrive(page, p.who, p.from);
    const bell = page.locator('[data-ntf-bell]');
    await expect(bell).toBeVisible({ timeout: 20000 });
    const from = pathOf(page);
    expect(from).not.toMatch(/notifications/);

    await bell.click();
    await expect(page.locator('.ntf .nt-tabs')).toBeVisible();
    expect(pathOf(page)).toBe(p.page);
    await page.mouse.move(400, 500);
    await expect(bell).toHaveCSS('background-color', GREEN);
    await expect(bell.locator('.ntf-bk')).toBeHidden();
    await bell.hover();
    await expect(bell.locator('.ntf-bk')).toBeVisible();
    await expect(bell).toHaveCSS('background-color', GREEN);
    await bell.click();
    await expect.poll(() => pathOf(page)).toBe(from);
    await expect(page.locator('.ntf')).toHaveCount(0);
    await expect(bell).not.toHaveClass(/ntf-on/);

    await bell.click();
    await page.locator('.ntf .nt-leave').click();
    await expect.poll(() => pathOf(page)).toBe(from);
    expect(errors).toEqual([]);
  });
}

test('without an earlier page, Back leads to the first screen of the portal', async ({ page }) => {
  await arrive(page, 'teacher', '/teacher/notifications');
  await page.locator('.ntf .nt-leave').click({ timeout: 20000 });
  await expect.poll(() => pathOf(page)).toBe('/teacher/dashboard');
});

test('after signing in straight to Notifications, Back does not lead to the sign-in page', async ({ page }) => {
  await page.goto(`${server.baseUrl}/signin`);
  await page.evaluate(([t, u]) => {
    sessionStorage.setItem('eams_token', t);
    sessionStorage.setItem('eams_user', JSON.stringify(u));
    location.href = '/teacher/notifications';
  }, [seed.teacher.token, seed.teacher.user]);
  await page.locator('.ntf .nt-leave').click({ timeout: 20000 });
  await expect.poll(() => pathOf(page)).toBe('/teacher/dashboard');
});

test('pages without their own screen: the profile menu leads to Notifications, and Back returns', async ({ browser, viewport }) => {
  test.setTimeout(120000);
  const wrong = {};
  const queue = [...NO_SCREEN];
  await Promise.all(Array.from({ length: 2 }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const page = await browser.newPage({ viewport });
      try {
        await arrive(page, 'sudo', `/${name}`);
        const from = pathOf(page);
        await page.locator('.msb-pbtn').first().click();
        await page.locator('.msb-menu [data-msb="notifications"]').click();
        await expect(page.locator('.ntf .nt-leave')).toBeVisible({ timeout: 30000 });
        expect(pathOf(page)).toBe('/admin/notifications');
        await expect(page.locator('[data-ntf-bell]')).toHaveCSS('background-color', GREEN);
        await page.locator('.ntf .nt-leave').click();
        await expect.poll(() => pathOf(page), { timeout: 15000 }).toBe(from);
      } catch (err) { wrong[name] = err.message.slice(0, 300); }
      await page.close();
    }
  }));
  expect(wrong).toEqual({});
});
