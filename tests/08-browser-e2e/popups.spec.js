// One popup style on every portal (UI plan, phase 3): the same sizes, the same place for Close and the buttons,
// only the middle scrolls, and the keyboard behaves the same everywhere.
const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

// These tests set the size of the window themselves: once is enough
test.skip(({ viewport }) => viewport.width !== 1366, 'the window size is set by the test');

let server; let seed;
test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('phoneFit'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

const SIZES = [[1440, 900], [1366, 768], [390, 844]];
const WIDTH = { sm: 440, md: 640, lg: 920, side: 480 };
const PAGES = {
  rooms: ['sudo', '/rooms/explorer'], control: ['sudo', '/control/overview'], export: ['sudo', '/export/dashboard'],
  manage: ['sudo', '/manage/overview'], logs: ['sudo', '/logs/overview'], settings: ['sudo', '/settings/institution'],
  admin: ['sudo', '/admin/dashboard'], controller: ['hod', '/controller/overview'], teacher: ['teacher', '/teacher'],
  student: ['student', '/student'], timetable: ['coordinator', '/timetable/grid']
};

/** Opens every popup of the page one after another and says what is wrong with its frame. */
async function frames(WIDTH) {
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const wrong = []; const W = window.innerWidth; const H = window.innerHeight; let seen = 0;
  for (const bg of document.querySelectorAll('[data-pop]')) {
    if (!bg.id) continue;
    // a record popup is empty until its record is loaded: its own frame is written by the page
    if (bg.hasAttribute('data-own-close') && !bg.querySelector('.mp-x, .mp-ft, .mp-bd, h2, h3')) continue;
    const pane = bg.closest('.pg'); const paneStyle = pane && pane.style.display; // some popups live inside one page of the portal
    if (pane && getComputedStyle(pane).display === 'none') pane.style.display = 'block';
    // two popups ask for a decision and cannot be closed without one
    const mustDecide = bg.classList.contains('no-escape-close') && bg.classList.contains('no-backdrop-close');
    window.MusterCoreModal ? window.MusterCoreModal.openModal(bg.id) : window.openModal(bg.id);
    await wait(60);
    const card = bg.querySelector('.mp-card'); const say = (t) => wrong.push(`${bg.id}: ${t}`);
    if (!card || !card.getClientRects().length) { say('did not open'); } else {
      seen += 1;
      const c = card.getBoundingClientRect(); const phone = W <= 720;
      if (c.left < -1 || c.right > W + 1 || c.top < -1 || c.bottom > H + 1) say(`runs off the screen (${Math.round(c.width)} x ${Math.round(c.height)})`);
      if (!phone && Math.abs(c.width - Math.min(WIDTH[bg.dataset.pop], W)) > 60 && c.width > WIDTH[bg.dataset.pop]) say(`is ${Math.round(c.width)}px wide, not ${WIDTH[bg.dataset.pop]}`);
      const x = [...bg.querySelectorAll('.mp-x')].filter((e) => e.getClientRects().length);
      if (mustDecide && !x.length) { /* on purpose */ } else if (x.length !== 1) say(`${x.length} close buttons`);
      else { const b = x[0].getBoundingClientRect(); if (b.top < c.top || b.bottom > c.bottom || b.right > c.right) say('close button out of reach'); }
      for (const foot of bg.querySelectorAll('.mp-ft')) {
        const f = foot.getBoundingClientRect();
        if (f.height && f.bottom > c.bottom + 1) say('buttons are below the edge');
      }
    }
    window.MusterCoreModal ? window.MusterCoreModal.closeModal(bg.id, true) : window.closeModal(bg.id, true);
    bg.classList.remove('open'); bg.style.display = 'none';
    if (pane) pane.style.display = paneStyle;
  }
  return { wrong, seen };
}

for (const [portal, [who, address]] of Object.entries(PAGES)) {
  test(`3.1 ${portal}: every popup fits, with Close and its buttons in reach, at 1440, 1366 and 390px`, async ({ browser }) => {
    test.setTimeout(90000);
    await Promise.all(SIZES.map(async ([width, height]) => {
      const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      // the teacher page closes its overdue popup when the server says that nothing is overdue, also while it is measured here
      await page.route('**/api/sessions/today*', (route) => route.fulfill({ status: 404, json: { error: 'Not in this test' } }));
      await signIn(page, seed[who]);
      await page.goto(server.baseUrl + address, { waitUntil: 'load' });
      // the shell appears once the page has checked the session
      await page.waitForFunction(() => { const shell = document.querySelector('#app-shell, .app-shell'); return typeof window.openModal === 'function' && (!shell || shell.getClientRects().length > 0); });
      const { wrong, seen } = await page.evaluate(frames, WIDTH);
      expect(wrong, `${portal} at ${width}px`).toEqual([]);
      expect(seen).toBeGreaterThan(0);
      await context.close();
    }));
  });
}

test('3.1 keyboard: focus stays inside, Escape closes only the top popup, focus goes back', async ({ page }) => {
  await signIn(page, seed.sudo);
  await page.goto(`${server.baseUrl}/logs/overview`, { waitUntil: 'load' });
  const opener = page.locator('button', { hasText: 'Clear Logs' }).first();
  await opener.focus();
  await page.keyboard.press('Enter');
  const pop = page.locator('#m-clear-logs');
  await expect(pop).toBeVisible();
  // a question that deletes something starts on Cancel, so Enter cannot delete by accident
  await expect(pop.locator('.mp-ft button', { hasText: 'Cancel' })).toBeFocused();
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement.closest('#m-clear-logs'))).toBe(true);
  }
  await page.evaluate(() => window.openModal('m-log-detail'));
  await expect(page.locator('#m-log-detail')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#m-log-detail')).toBeHidden();
  await expect(pop).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  await expect(opener).toBeFocused();
});

test('3.1 a long popup scrolls in the middle only', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await signIn(page, seed.sudo);
  await page.goto(`${server.baseUrl}/logs/overview`, { waitUntil: 'load' });
  const at = await page.evaluate(async () => {
    window.openModal('m-log-detail');
    const box = document.getElementById('modal-body-content');
    box.innerHTML = '<p>line</p>'.repeat(200);
    const top = () => ['.mp-hd', '.mp-ft'].map((s) => Math.round(document.querySelector(`#m-log-detail ${s}`).getBoundingClientRect().top));
    await new Promise((r) => { setTimeout(r, 300); });
    const before = top(); box.scrollTop = 1e6; const scrolled = box.scrollTop;
    return { before, after: top(), scrolled };
  });
  expect(at.scrolled).toBeGreaterThan(100);
  expect(at.after).toEqual(at.before);
  await expect(page.locator('#m-log-detail .mp-ft button')).toBeInViewport();
});

test('3.3 the faculty conflict stands side by side and the day names do not break', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await signIn(page, seed.coordinator);
  await page.route('**/timetable/faculty-schedule**', (r) => r.fulfill({ json: { ok: true, slots: [] } }));
  await page.goto(`${server.baseUrl}/timetable/grid`, { waitUntil: 'load' });
  await page.waitForFunction(() => typeof window.openFacultyConflictModal === 'function');
  await page.evaluate(() => { window.openFacultyConflictModal({ teacher: 'Ravi', day: 'Wednesday', period: 'P3', conflictingClass: 'III CSE B', conflictingSubject: 'Operating Systems', conflictingRoom: 'B-103' }, { section: 'II CSE A', subject: 'Maths', room: 'A-204', teacher: 'Ravi', day: 'Wednesday', period: 'P3' }); });
  const cards = page.locator('#fcm-comparison .fcm-card');
  await expect(cards).toHaveCount(2);
  const [a, b] = await cards.evaluateAll((list) => list.map((e) => e.getBoundingClientRect().toJSON()));
  expect(Math.abs(a.top - b.top)).toBeLessThan(2);
  expect(b.left).toBeGreaterThan(a.right);
  const days = await page.locator('.fcm-tt-table .day-cell').evaluateAll((list) => list.map((e) => { const range = document.createRange(); range.selectNodeContents(e); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; }));
  expect(days.length).toBeGreaterThan(4);
  expect(days.every((n) => n === 1)).toBe(true);
});
