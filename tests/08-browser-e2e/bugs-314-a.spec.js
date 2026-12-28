'use strict';

// The bugs that 3.13 left open, group A: windows and keyboard. Each one is checked where the user sees it.

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

// The label of BUG-112 is only shown away from localhost
test.use({ launchOptions: { args: ['--no-sandbox', '--host-resolver-rules=MAP muster.test 127.0.0.1'] } });

let server; let seed;
test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('bugs314'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

async function open(page, who, address, base = server.baseUrl) {
  await page.clock.install({ time: new Date(seed.now) });
  await signIn(page, seed[who]);
  await page.goto(base + address);
}

const PORTALS = {
  admin: ['sudo', '/admin/dashboard'], student: ['student', '/student'], timetable: ['coordinator', '/timetable/grid'],
  controller: ['hod', '/controller/overview'], manage: ['sudo', '/manage/overview'], rooms: ['sudo', '/rooms/explorer'],
  teacher: ['teacher', '/teacher'], control: ['sudo', '/control/overview'], settings: ['sudo', '/settings/institution'],
  logs: ['sudo', '/logs/overview'], export: ['sudo', '/export/dashboard'],
};

/** Opens every popup of the page, presses its X, and names those that stay. Popups with data-own-close need their record. */
async function pressEveryX() {
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const stay = []; let closed = 0;
  for (const bg of document.querySelectorAll('[data-pop]:not([data-own-close])')) {
    if (!bg.id) continue;
    window.MusterCoreModal.openModal(bg.id);
    await wait(30);
    const x = bg.querySelector('.mp-x');
    if (x) {
      x.click();
      await wait(30);
      if (bg.classList.contains('open')) stay.push(bg.id); else closed += 1;
    }
    bg.classList.remove('open'); bg.style.display = 'none';
  }
  return { stay, closed };
}

test('BUG-111 the X closes every popup of every portal', async ({ browser }) => {
  test.setTimeout(90000);
  const results = await Promise.all(Object.entries(PORTALS).map(async ([portal, [who, address]]) => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await open(page, who, address);
    await page.waitForFunction(() => { const shell = document.querySelector('#app-shell, .app-shell'); return !!window.MusterCoreModal && (!shell || shell.getClientRects().length > 0); }, null, { timeout: 60000 });
    const result = await page.evaluate(pressEveryX);
    await context.close();
    return [portal, result];
  }));
  for (const [portal, { stay }] of results) expect(stay, portal).toEqual([]);
  expect(results.reduce((sum, [, { closed }]) => sum + closed, 0)).toBeGreaterThan(80);
});

test('BUG-111 Add Department closes with a click on its X', async ({ page }) => {
  await open(page, 'sudo', '/admin/department');
  await page.getByRole('button', { name: /Add Department/i }).first().click();
  const popup = page.locator('#m-add-dept');
  await expect(popup).toBeVisible();
  await popup.locator('.mp-x').click();
  await expect(popup).toBeHidden();
});

test('BUG-107 after Escape at the password question the keyboard is back in the teacher window', async ({ page }) => {
  await open(page, 'sudo', '/admin/teachers');
  await page.waitForFunction((id) => (window.openTeacherModal(id), document.getElementById('m-tch-detail').classList.contains('open')), seed.meena.user.trackId, { timeout: 20000 });
  const popup = page.locator('#m-tch-detail');
  await popup.locator('details > summary').first().click();
  await popup.locator('[data-rec="delete"]').click();
  await expect(page.locator('#m-special-pw')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#m-special-pw')).toBeHidden();
  const focus = () => page.evaluate(() => { const a = document.activeElement; return a.closest('#m-tch-detail') ? a.textContent.trim() || a.getAttribute('aria-label') : `outside: ${a.tagName}`; });
  expect(await focus()).toBe('Actions');
  const seen = new Set();
  for (let i = 0; i < 15; i += 1) {
    await page.keyboard.press('Tab');
    const at = await focus();
    expect(at).not.toContain('outside');
    seen.add(at);
  }
  expect(seen.size, 'Tab moves from control to control').toBeGreaterThan(4);
  expect([...seen]).toContain('Actions');
});

/** Meena's class of this period, all marked, ready to save. */
async function openRollCall(page) {
  await open(page, 'meena', '/teacher/attendance');
  await page.addLocatorHandler(page.locator('#m-live-slot.open'), () => page.evaluate(() => window.LiveSlotPrompt.close('dismiss'))); // the reminder of a class that has begun
  const button = page.locator('#rc-save-btn');
  // The reminder can open in the very moment of the click and take it, so press again until the roll call is there
  await expect(async () => {
    if (!(await button.isVisible())) await page.locator('#pg-att').getByText('Roll call', { exact: true }).click({ timeout: 5000 });
    await expect(button).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 40000 });
  await page.locator('#rc-topic').fill('Finite automata');
  const unmarked = page.getByRole('button', { name: /all present/i }).first();
  if (await unmarked.count()) await unmarked.click();
  await expect(button).toBeEnabled();
  return button;
}
const saves = (page) => { const sent = []; page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/attendance$/.test(new URL(r.url()).pathname)) sent.push(r.url()); }); return sent; };

test('BUG-117 the button says that it must be held, and a short click explains it', async ({ page }) => {
  const sent = saves(page);
  const button = await openRollCall(page);
  await expect(button).toContainText('Hold 3 s to save');
  await button.click();
  await expect(page.locator('#rc-save-sub')).toHaveText('Not saved yet. Keep the button pressed for 3 seconds.');
  await page.waitForTimeout(500);
  expect(sent).toEqual([]);
  await button.hover();
  await page.mouse.down();
  await page.waitForTimeout(3300);
  await page.mouse.up();
  await expect(page.locator('#pg-att .sbar b')).toContainText('Saved', { timeout: 10000 });
  expect(sent).toHaveLength(1);
});

test('an open roll call stays open when the rest of the page has finished loading', async ({ page }) => {
  let release; const gate = new Promise((r) => { release = r; });
  await page.route('**/api/teacher/me/roster**', async (route) => { await gate; await route.continue(); });
  const button = await openRollCall(page);
  await page.locator('#rc-topic').fill('Written before the data came');
  const answered = page.waitForResponse('**/api/teacher/me/roster**');
  release();
  await answered;
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000);
  await expect(button).toBeVisible();
  await expect(page.locator('#rc-topic')).toHaveValue('Written before the data came');
});

test('BUG-117 a keyboard holds Enter, a screen reader presses once', async ({ browser }) => {
  for (const save of [
    async (page, button) => { await button.focus(); await page.keyboard.down('Enter'); await page.waitForTimeout(3300); await page.keyboard.up('Enter'); },
    (page, button) => button.evaluate((b) => b.click()), // what assistive software sends: a click without a pointer or a key
  ]) {
    const page = await browser.newPage();
    const sent = saves(page);
    const button = await openRollCall(page);
    await button.press('Space'); // a short press of a key does not save
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);
    await save(page, button);
    await expect.poll(() => sent.length, { timeout: 10000 }).toBe(1);
    await page.close();
  }
});

test.describe('BUG-112', () => {
  for (const [who, address, viewport] of [
    ['meena', '/teacher', { width: 1366, height: 768 }], ['meena', '/teacher', { width: 390, height: 844 }], ['sudo', '/admin/dashboard', { width: 1366, height: 768 }],
    ['student', '/student', { width: 390, height: 844 }], ['hod', '/controller/overview', { width: 1366, height: 768 }], ['sudo', '/timetable/grid', { width: 1366, height: 768 }],
  ]) {
    test(`the Development mode label is not rendered on ${address} at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(page, who, address, server.baseUrl.replace('127.0.0.1', 'muster.test'));
      await expect(page.locator('#muster-dev-mode-pill')).toHaveCount(0);
    });
  }
});
