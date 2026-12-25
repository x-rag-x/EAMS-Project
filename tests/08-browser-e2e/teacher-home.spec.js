'use strict';

// The teacher's home page and defaulter list, signed in, against totals known beforehand.
// Launch audit 2026-12-24, L4: they counted only the newest 200 marks and named students who were fine.

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

let server;

test.beforeAll(async () => { server = await startSeededServer('teacherHome'); });
test.afterAll(async () => { if (server) await server.stop(); });

test('names only the students who are really below 75%, and counts today alone as today', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const { seed, baseUrl } = server;
  await signIn(page, seed);

  await page.goto(`${baseUrl}/teacher`);
  await expect(page.locator('#kpi-defaulters-cnt')).toHaveText('1', { timeout: 20000 });
  await expect(page.locator('#kpi-avg-rate')).toHaveText('75%');
  await expect(page.locator('#kpi-rate-sub')).toHaveText('3 of 4 present');
  await expect(page.locator('#defmini .defrow')).toHaveCount(1);
  await expect(page.locator('#defmini')).toContainText(seed.below);
  await expect(page.locator('#defmini')).toContainText(`${seed.belowPct}%`);
  await expect(page.locator('#defmini')).not.toContainText(seed.above);

  // "View list" shows the same student, with every class counted
  await page.locator('.kpi-card.kpi-amber').click();
  const rows = page.locator('#deftbody-mc tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(seed.below);
  await expect(rows.first()).toContainText('121');
  expect(errors).toEqual([]);
});
