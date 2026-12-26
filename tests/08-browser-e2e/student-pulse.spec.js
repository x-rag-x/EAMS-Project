'use strict';

// How often an open student page asks whether attendance is open. With the whole college online this is most of the
// server's work, so the pace matters. Launch audit 2026-12-24, "Load".

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

let server;

test.beforeAll(async () => { server = await startSeededServer('studentHome'); });
test.afterAll(async () => { if (server) await server.stop(); });

test('asks when it opens, then twice a minute, and at once when it comes back to the front', async ({ page }) => {
  let asked = 0;
  let settled = 0;
  page.on('request', (r) => { if (r.url().includes('/api/student/pulse')) asked++; });
  page.on('response', (r) => { if (r.url().includes('/api/student/pulse')) settled++; });
  page.on('requestfailed', (r) => { if (r.url().includes('/api/student/pulse')) settled++; });
  await page.clock.install();
  await signIn(page, server.seed);
  await page.goto(`${server.baseUrl}/student`);
  await expect.poll(() => settled, { timeout: 15000 }).toBeGreaterThan(0);

  const opened = asked;
  for (let i = 0; i < 24; i++) {
    await page.clock.runFor(5000); // two minutes, in steps so the answers can arrive
    // Let each real answer settle before advancing the fake clock again, or netStore's 6s fallback timer triggers a revalidation.
    if (settled < asked) await expect.poll(() => settled, { timeout: 10000 }).toBe(asked);
  }
  expect(asked - opened).toBeGreaterThanOrEqual(3);
  expect(asked - opened).toBeLessThanOrEqual(4);

  const before = asked;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => asked).toBe(before + 1);
});
