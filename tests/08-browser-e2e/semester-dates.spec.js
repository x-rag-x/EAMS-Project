'use strict';

// Semester change, phase 1: the semester dates table of Manage > Years.

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

let server; let seed;
test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('semesterDates'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

async function open(page, who) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await signIn(page, who);
  await page.goto(`${server.baseUrl}/manage/years`);
  await expect(page.locator('#term-dates-tbody tr')).toHaveCount(4, { timeout: 20000 });
  return errors;
}

test('an admin enters the dates of a semester, and is told why a date is refused', async ({ page }) => {
  const errors = await open(page, seed.sudo);
  const row = n => page.locator(`#term-dates-tbody tr[data-semester="${n}"]`);
  await expect(row(1)).toContainText('Closed');
  await expect(row(1).locator('input')).toHaveCount(0);
  await expect(row(3)).toContainText('Running, date missing');

  await row(2).getByLabel('Effective from').fill('2025-12-15');
  await row(2).getByRole('button', { name: /Save/ }).click();
  await expect(page.locator('body')).toContainText('Semester I runs until 20 December 2025. Choose 22 December 2025 or later.');

  await row(3).getByLabel('Effective from').fill('2026-06-22');
  await row(3).getByRole('button', { name: /Save/ }).click();
  await expect(row(3)).toContainText('Planned');
  await row(2).getByLabel('Effective from').fill('2026-01-05');
  await row(2).getByRole('button', { name: /Save|Retry/ }).click();
  await expect(row(2)).toContainText('Planned');

  await page.reload();
  await expect(row(2).getByLabel('Effective from')).toHaveValue('2026-01-05', { timeout: 20000 });
  await expect(row(3).getByLabel('Effective from')).toHaveValue('2026-06-22');
  expect(errors).toEqual([]);
});

test('a person who may only look sees the dates without fields', async ({ page }) => {
  const errors = await open(page, seed.viewer);
  await expect(page.locator('#term-dates-tbody input, #term-dates-tbody [data-save], #years-tbody [data-edit]')).toHaveCount(0);
  await expect(page.locator('#term-dates-tbody')).toContainText('18 Aug 2025');
  expect(errors).toEqual([]);
});

test('saving the academic year keeps the regulation of the batch and sends no semester', async ({ page }) => {
  const errors = await open(page, seed.sudo);
  await expect(page.locator('#current-year-display')).toContainText(/Year II.*2025-2029.*Semester 3 of 8.*Next: semester 4/s);
  await page.locator('#years-tbody').getByRole('button', { name: 'Edit 2026-2027' }).click();
  await expect(page.locator('.batch-row')).toHaveCount(1);
  await expect(page.locator('.batch-regulation')).toHaveValue('2025');
  const sent = page.waitForRequest(r => r.method() === 'PUT' && /\/api\/year\//.test(r.url()));
  await page.locator('#ym-save-btn').click();
  expect((await sent).postDataJSON().batches).toEqual([{ batch: '2025-2029', batchTrackId: 'TR-BATCH-2529', regulation: '2025' }]);
  expect(errors).toEqual([]);
});

test('a coming academic year is planned, shown with its history, and hidden', async ({ page }) => {
  const errors = await open(page, seed.sudo);
  await page.getByRole('button', { name: '+ Add academic year' }).click();
  await expect(page.locator('#ym-acad-year')).toHaveValue('2027-2028');
  await expect(page.locator('#ym-effective')).toHaveValue('2027-07-01');
  await expect(page.locator('.batch-row')).toHaveCount(2);
  await page.locator('#ym-quick-row').getByRole('button', { name: '+ Year I', exact: true }).click();
  await expect(page.locator('.batch-row')).toHaveCount(2);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/years-popup.png` });
  await page.locator('#ym-save-btn').click();
  const row = page.locator('#years-tbody tr', { hasText: '2027-2028' });
  await expect(row).toContainText('Planned', { timeout: 15000 });
  await expect(row).toContainText('1 Jul 2027');
  await expect(page.locator('#years-tbody tr', { hasText: '2026-2027' })).toContainText('Current');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/years.png`, fullPage: true });

  await row.getByRole('button', { name: 'Edit 2027-2028' }).click();
  await page.locator('#ym-effective').fill('2027-07-05');
  await page.locator('#ym-save-btn').click();
  await expect(row).toContainText('5 Jul 2027', { timeout: 15000 });
  await row.getByRole('button', { name: 'History of 2027-2028' }).click();
  await expect(page.locator('.yr-history')).toContainText('effective date');
  await expect(page.locator('.yr-history')).toContainText('01 Jul 2027 to 05 Jul 2027');
  await row.getByRole('button', { name: 'Hide 2027-2028' }).click();
  await expect(row).toContainText('Hidden', { timeout: 15000 });
  expect(errors).toEqual([]);
});

test('the class forms of Admin show the semester of the batch, and nobody can type one', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await signIn(page, seed.sudo);
  await page.goto(`${server.baseUrl}/admin`);
  await page.waitForFunction(() => typeof window.openAddClassModal === 'function' && window.YEAR_CONFIG && window.YEAR_CONFIG.batches.length, null, { timeout: 20000 });
  await page.evaluate(() => window.openAddClassModal());
  await page.locator('#nc-batch').evaluate(el => { el.value = '2025-2029'; el.dispatchEvent(new Event('change')); });
  await expect(page.locator('#nc-yr')).toHaveValue('II Year');
  await expect(page.locator('#nc-sem')).toHaveValue('III');
  await expect(page.locator('#nc-sem')).not.toBeEditable();
  await expect(page.locator('#nc-preview-badge')).toContainText('II Year · Semester III');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/add-class.png` });
  expect(errors).toEqual([]);
});
