'use strict';

// MUSTER_UI_PLAN.md, phase 2: every page of the staff portals fits a phone of 390px, and nothing changes on a computer.

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

const PHONE = { width: 390, height: 844 };
const PAGES = {
  controller: ['hod', 'overview management/classes management/tools management/people management/rights inbox live attendance/summary attendance/shortage attendance/log attendance/reports students/directory students/activities students/leaves staff/directory staff/workload staff/leaves notices/write notices/sent department/policy department/delegations department/activity notifications profile'],
  settings: ['sudo', 'institution academic attendance teachers models broadcast drive-sync mailer security trust history advanced'],
  rooms: ['sudo', 'explorer maintenance boards hall-shifts audit'],
  admin: ['sudo', 'dashboard department class student teacher access/departments access/wardens access/institution access/requests access/portal-admins reports/department reports/overall reports/student trust/settings trust/students trust/windows trust/queues trust/history grievance notifications profile'],
  control: ['sudo', 'overview users/students users/teachers users/attendance pages maintenance data-safety/overview data-safety/backups data-safety/recover data-safety/export data-safety/cleanup backup drive archive data-health recycle-bin data broadcasts'],
  manage: ['sudo', 'overview calendar exam/dates exam/attendance subjects years'],
  export: ['sudo', 'dashboard student class subject teacher department bulk timetable templates history authorize'],
  logs: ['sudo', 'overview admin security'],
  timetable: ['sudo', 'dashboard grid manage-matrix workload rooms exports autogen subjects history rulebook'],
  teacher: ['teacher', 'schedule/timetable schedule/week schedule/day reports/insights registry/roster'],
};

// These tests set the size of the window themselves: once is enough
test.skip(({ viewport }) => viewport.width !== 1366, 'the window size is set by the test');

let server;
let seed;
test.beforeAll(async () => { server = await startSeededServer('phoneFit'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

async function open(page, who, address, size = PHONE) {
  await page.setViewportSize(size);
  await signIn(page, seed[who]);
  await page.goto(server.baseUrl + address, { waitUntil: 'domcontentloaded' });
}

/** What does not fit: the width of the page, and buttons and fields past the edge or cut by the box around them. */
function misfits() {
  const W = window.innerWidth;
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); };
  const out = document.documentElement.scrollWidth > W ? [`page is ${document.documentElement.scrollWidth}px wide`] : [];
  for (const e of document.body.querySelectorAll('button, a[href], [role=button], select, input:not([type=hidden])')) {
    if (e.closest('.msb, .modal-bg, [aria-hidden=true], .att-drawer, .tt-scratchpad-drawer') || !shown(e)) continue;
    const r = e.getBoundingClientRect();
    let edge = [0, W];
    for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) {
      const o = getComputedStyle(n).overflowX;
      if (o === 'auto' || o === 'scroll') { edge = null; break; } // scrolls in its own box
      if (o === 'hidden' || o === 'clip') { const b = n.getBoundingClientRect(); edge = [Math.max(edge[0], b.left), Math.min(edge[1], b.right)]; }
    }
    if (edge && (r.left < edge[0] - 1 || r.right > edge[1] + 1)) out.push(`${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''} "${(e.innerText || e.placeholder || '').trim().slice(0, 24)}" ${Math.round(r.left)} to ${Math.round(r.right)}`);
  }
  return out.slice(0, 6);
}

for (const [portal, [who, list]] of Object.entries(PAGES)) {
  test(`2 ${portal}: every page is 390px wide and no button is cut off`, async ({ browser }) => {
    test.setTimeout(150000);
    const wrong = {};
    const queue = list.split(' ');
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let at = queue.shift(); at; at = queue.shift()) {
        const page = await browser.newPage({ viewport: PHONE });
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await open(page, who, `/${portal}/${at}`);
        await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
        // the page may still be filling: it only counts when it stays wrong
        let found = [];
        for (let i = 0; i < 8; i++) { await page.waitForTimeout(500); found = await page.evaluate(misfits); if (!found.length && i > 1) break; }
        if (found.length || errors.length) wrong[at] = [...found, ...errors];
        await page.close();
      }
    }));
    expect(wrong).toEqual({});
  });
}

test('2.1 the top bar has the menu, the page name on one line, the search, the bell and More', async ({ page }) => {
  await open(page, 'sudo', '/settings/security');
  const bar = page.locator('.topbar');
  const name = bar.locator('.phn-name');
  await expect(name).toHaveText('Security & Auth', { timeout: 20000 });
  expect(await name.evaluate((e) => e.getClientRects().length === 1 && e.offsetHeight < 34)).toBe(true);
  await expect(bar.locator('.msb-toggle')).toBeVisible();
  await expect(bar.locator('.mbell')).toBeVisible();
  await expect(page.locator('#settings-global-search')).toBeHidden();
  await expect(page.locator('#top-time')).toBeHidden();

  await bar.getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('#settings-global-search')).toBeFocused();
  await expect(name).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(name).toBeVisible();

  const more = bar.getByRole('button', { name: 'More' });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(page.locator('#phn-more')).toContainText('System Online');
  await expect(page.locator('#top-time')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#phn-more')).toBeHidden();
  await expect(more).toBeFocused();
});

test('2.1 the buttons of the Rooms top bar work from the More menu', async ({ page }) => {
  await open(page, 'sudo', '/rooms/explorer');
  await expect(page.locator('.phn-name')).toHaveText('Blocks Explorer', { timeout: 20000 });
  await expect(page.locator('#btn-topbar-primary')).toBeHidden();
  await page.locator('.topbar').getByRole('button', { name: 'More' }).click();
  await page.locator('#btn-topbar-primary').click();
  await expect(page.locator('#modal-block')).toHaveClass(/open/);
  await expect(page.locator('#phn-more')).toBeHidden();
});

test('2.1 the timetable has the same bar, with the open environment under the page name', async ({ page }) => {
  await open(page, 'coordinator', '/timetable/grid');
  const bar = page.locator('.tt-workspace');
  await expect(page.locator('.phn-name')).toHaveText('Timetable Matrix', { timeout: 25000 });
  const before = await bar.getAttribute('data-tt-mode');
  await page.locator('.phn-more-btn').click();
  const toggle = page.locator('#phn-more #envToggle');
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await toggle.press('Enter');
  await expect(bar).not.toHaveAttribute('data-tt-mode', before);
  await expect(page.locator('#phn-more')).toBeVisible(); // the switch leaves the menu open, so the person sees it move
  await page.keyboard.press('Escape');
  await expect(page.locator('.phn-more-btn')).toBeFocused();
});

test('2.1 on a computer nothing is moved, and turning the phone puts it back', async ({ page }) => {
  await open(page, 'sudo', '/settings/security', { width: 1366, height: 768 });
  await expect(page.locator('#top-time')).toBeVisible({ timeout: 20000 });
  const order = () => page.evaluate(() => [...document.querySelectorAll('.topbar *')].map((e) => e.id || e.className).join());
  const before = await order();
  expect(before).not.toContain('phn-');
  await page.setViewportSize(PHONE);
  await expect(page.locator('.phn-name')).toBeVisible();
  await page.setViewportSize({ width: 1366, height: 768 });
  await expect(page.locator('.phn-name')).toHaveCount(0);
  expect(await order()).toBe(before);
});

test('2.2 the main button comes first and takes the whole width', async ({ page }) => {
  await open(page, 'sudo', '/manage/calendar');
  const main = page.locator('#pg-calendar .page-actions .btn-pri', { hasText: 'Auto-Fill' });
  await expect(main).toBeVisible({ timeout: 20000 });
  const [row, first, other] = await Promise.all([page.locator('#pg-calendar .page-hd .page-actions').boundingBox(), main.boundingBox(), page.locator('#delete-month-btn').boundingBox()]);
  expect(Math.round(first.width)).toBe(Math.round(row.width));
  expect(first.y).toBeLessThan(other.y);
});

test('2.3 a table row is a card with its main facts, and the rest behind Details', async ({ page }) => {
  await open(page, 'sudo', '/admin/trust/students');
  const card = page.locator('#trust-students-tbody tr', { hasText: 'Asha K' });
  await expect(card).toBeVisible({ timeout: 20000 });
  expect((await card.boundingBox()).width).toBeLessThanOrEqual(390);
  await expect(card.locator('td[data-phn="Class / Dept"]')).toBeVisible();
  await expect(card.locator('td[data-phn="Trust Score"]')).toBeVisible();
  await expect(card.locator('td[data-phn="Advisor Consent"]')).toBeHidden();
  await card.getByRole('button', { name: 'Details' }).click();
  await expect(card.locator('td[data-phn="Advisor Consent"]')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#m-trust-drawer')).not.toHaveClass(/open/);

  await page.setViewportSize({ width: 1366, height: 768 });
  await expect(card.locator('td')).toHaveCount(8);
  await expect(card.locator('td').last()).toHaveCSS('display', 'table-cell');
});

test('2.4 counters stand two in a row', async ({ page }) => {
  for (const [address, card] of [['/admin/department', '#stats-dept > *'], ['/rooms/explorer', '.facilities-kpi-row > *'], ['/control/users/students', '#ug-stats-strip > *'], ['/admin/trust/students', '.trust-kpis > *']]) {
    await open(page, 'sudo', address);
    await expect(page.locator(card).nth(1), address).toBeVisible({ timeout: 20000 });
    await expect(async () => { // a page may draw its counters again while they are measured
      const [a, b, c] = await page.locator(card).evaluateAll((list) => list.slice(0, 3).map((e) => e.getBoundingClientRect().toJSON()));
      expect(a.width, address).toBeGreaterThan(0);
      expect(Math.abs(a.y - b.y), address).toBeLessThan(2);
      expect(c.y, address).toBeGreaterThan(a.y + 10);
      expect(b.x + b.width, address).toBeLessThanOrEqual(390);
    }).toPass({ timeout: 8000 });
  }
});

const LISTS = [
  ['Admin Teachers', 'sudo', '/admin/teacher', '#tgr .teacher-card'],
  ['Trust students', 'sudo', '/admin/trust/students', '#trust-students-tbody tr:not(.phn-row-more)'],
  ['Timetable Subjects', 'sudo', '/timetable/subjects', '.tt-subj-catalog .cs-sb'],
  ['Hostel roll call', 'warden', '/hostel/tonight', '#roster-cards-container .resident-card'],
];
for (const [name, who, address, item] of LISTS) {
  test(`2.5 ${name} loads 20 at a time on a phone, and all at once on a computer`, async ({ page }) => {
    await open(page, who, address);
    if (who === 'warden') { // the names come with the roll call
      await page.locator('#open-rollcall-btn').click();
      await page.getByRole('button', { name: 'Open Roll Call' }).last().click();
    }
    await expect(page.locator(item).nth(19)).toBeAttached({ timeout: 25000 });
    await expect(page.locator(item)).toHaveCount(20);
    await page.getByRole('button', { name: /^Show 20 more/ }).click();
    await expect(page.locator(item)).toHaveCount(40);
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.getByRole('button', { name: /^Show \d+ more/ })).toHaveCount(0);
    await expect.poll(() => page.locator(item).count()).toBeGreaterThan(40);
  });
}
