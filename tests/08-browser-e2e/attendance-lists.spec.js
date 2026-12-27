'use strict';

// BUG-029: Admin > Attendance, "By Student" and "By Department", and the same percentage on the HOD and student pages.

const path = require('path');
const { test, expect } = require('@playwright/test');
const ExcelJS = require('exceljs');
const { startSeededServer, signIn } = require('./seededServer');

let server; let seed;
test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('attendanceLists'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

const shot = async (page, name) => { await expect(page.locator('#page-loader')).toBeHidden({ timeout: 15000 }); await page.screenshot({ path: path.join(__dirname, '..', '_artifacts', `attendance-${name}.png`) }); };
async function open(page, who, address) {
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(e.message));
  page.on('response', (r) => { if (r.status() >= 500) page.problems.push(`${r.status()} ${r.url()}`); });
  await page.clock.install({ time: new Date(seed.now) });
  await signIn(page, seed[who]);
  await page.goto(server.baseUrl + address);
}
const rows = (page) => page.locator('#pg-reports tbody tr');
const total = (page, label) => page.locator('.atl-totals div', { hasText: label }).locator('b');

test('"Open analytics" leads to the list by student, in pages and with totals of everybody', async ({ page }) => {
  await open(page, 'sudo', '/admin');
  await page.locator('[data-act="analytics"]').first().click();
  await expect(page).toHaveURL(/\/admin\/attendance(\/students)?$/);
  await expect(rows(page)).toHaveCount(50);
  await expect(total(page, 'Students')).toHaveText(String(seed.everybody));
  await expect(page.locator('.stx-head p')).toContainText('Academic year 2026');
  await shot(page, 'students');
  const first = await rows(page).first().innerText();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(rows(page)).toHaveCount(seed.everybody - 50);
  expect(await rows(page).first().innerText()).not.toBe(first);
  await expect(total(page, 'Students')).toHaveText(String(seed.everybody));
  expect(page.problems).toEqual([]);
});

test('search, class, dates and the minimum filter the list; the class without a register shows dashes', async ({ page }) => {
  await open(page, 'sudo', '/admin/attendance/students');
  await expect(rows(page)).toHaveCount(50);
  await page.locator('#atl-q').fill(seed.asha.registerNo);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('65.5%');
  await expect(rows(page)).toContainText('+3% correction');
  await expect(page.locator('#atl-q')).toBeFocused();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.getByLabel('Below minimum attendance').check();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(seed.asha.name);
  await page.getByLabel('Below minimum attendance').uncheck();
  await page.locator('[data-filter="classId"]').selectOption({ label: 'II CSE C' });
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).first().locator('td').nth(3)).toHaveText('—');
  await expect(rows(page).first().locator('td').nth(5)).toHaveText('—');
  await expect(total(page, 'Attendance')).toHaveText('—');
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.locator('[data-filter="from"]').fill('2026-12-16');
  await page.locator('#atl-q').fill(seed.asha.registerNo);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('100%');
  await expect(page.locator('.stx-head p')).toContainText('not counted here');
  await page.locator('[data-filter="to"]').fill('2026-12-01');
  await expect(page.getByRole('alert')).toContainText('The first date must be before the last date.');
  expect(page.problems).toEqual([]);
});

test('what is typed while a list loads stays, also a space at the end', async ({ page }) => {
  await open(page, 'sudo', '/admin/attendance/students');
  await expect(rows(page)).toHaveCount(50);
  await page.route('**/api/attendance-lists/students?*', async (route) => { await new Promise((r) => { setTimeout(r, 600); }); await route.continue(); });
  const box = page.locator('#atl-q');
  await box.click();
  const first = seed.asha.name.split(' ')[0];
  const answer = page.waitForResponse((r) => r.url().includes(`q=${first}`));
  await page.keyboard.type(`${first} `);
  await answer;
  await expect(rows(page)).toHaveCount(1);
  await expect(box).toBeFocused();
  await page.keyboard.type(seed.asha.name.slice(first.length + 1));
  await expect(box).toHaveValue(seed.asha.name);
  await expect(page.getByRole('button', { name: 'Clear all' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(box).toHaveValue('');
  await expect(rows(page)).toHaveCount(50);
  await expect(page.getByRole('button', { name: 'Clear all' })).toBeHidden();
  expect(page.problems).toEqual([]);
});

test('by department: classes, students, periods and the number below the minimum', async ({ page }) => {
  await open(page, 'sudo', '/admin/attendance/departments');
  await expect(page.getByRole('button', { name: 'By Department' })).toHaveAttribute('aria-pressed', 'true');
  const cse = rows(page).filter({ hasText: 'Computer Science' });
  await expect(cse.locator('td').nth(3)).toHaveText('8');
  await expect(cse.locator('td').nth(5)).toHaveText('1');
  await expect(rows(page).filter({ hasText: 'Information Technology' }).locator('td').nth(4)).toHaveText('—');
  await shot(page, 'departments');
  await page.getByRole('button', { name: 'By Student' }).click();
  await expect(page).toHaveURL(/\/admin\/attendance\/students$/);
  await expect(rows(page)).toHaveCount(50);
  await page.reload();
  await expect(rows(page)).toHaveCount(50);
  expect(page.problems).toEqual([]);
});

test('the Excel file has the rows of the filters in use', async ({ page }) => {
  await open(page, 'sudo', '/admin/attendance/students');
  await page.getByLabel('Below minimum attendance').check();
  await expect(rows(page)).toHaveCount(1);
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export to Excel' }).click()]);
  expect(file.suggestedFilename()).toBe('attendance-by-student-2027-01-04.xlsx');
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await file.path());
  const lines = book.worksheets[0].getSheetValues().slice(6).map((r) => r.slice(1));
  expect(lines.map((r) => [r[0], r[4], r[5], r[6]])).toEqual([[seed.asha.registerNo, 8, 5, 65.5]]);
});

test('the HOD and the student see the same percentage, and the HOD page names the real minimum', async ({ page, browser }) => {
  await open(page, 'hod', '/hod/attendance/shortage');
  await expect(page.locator('#defaulters-tbody tr')).toHaveCount(1);
  await expect(page.locator('#defaulters-tbody')).toContainText('65.5%');
  await expect(page.locator('#tab-def-condonation')).toContainText('65% to 75%');
  await expect(page.locator('#defaulter-threshold-lbl')).toHaveText('below 75% this academic year, up to yesterday');
  const other = await browser.newPage();
  await open(other, 'student', '/student/attendance');
  await expect(other.locator('#view-sx-attendance')).toContainText('65.5%');
  await expect(other.locator('#view-sx-attendance')).toContainText('+3%');
  expect([...page.problems, ...other.problems]).toEqual([]);
  await other.close();
});

test('on a phone the page fits, and a teacher has no way in', async ({ page, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'sudo', '/admin/attendance/students');
  await expect(page.locator('#pg-reports .atl-totals')).toBeVisible();
  await expect(page.locator('#pg-reports')).toContainText(`of ${seed.everybody} students`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'phone');
  const inside = await page.locator('.atl .push').evaluate((el) => el.lastElementChild.getBoundingClientRect().right <= el.closest('.atl').getBoundingClientRect().right + 1);
  expect(inside, 'the export button stays inside the page').toBe(true);
  await page.evaluate(() => document.querySelector('#atl-students tbody tr:nth-child(5)').scrollIntoView());
  await shot(page, 'phone-list');
  await page.getByRole('button', { name: 'By Department' }).click();
  await expect(rows(page).first()).toBeVisible();
  await shot(page, 'phone-departments');
  const answer = await fetch(`${server.baseUrl}/api/attendance-lists/students`, { headers: { Authorization: `Bearer ${seed.teacher.token}` } });
  expect(answer.status).toBe(403);
  expect(page.problems).toEqual([]);
});
