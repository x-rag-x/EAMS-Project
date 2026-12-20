'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { test, expect } = require('@playwright/test');

const ROOT = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORTALS = fs.readdirSync(PUBLIC_DIR)
  .filter((n) => n.endsWith('.html'))
  .sort();

let serverProc = null;
let baseUrl = '';

test.beforeAll(async () => {
  const runnerPath = path.join(__dirname, 'test-server-runner.js');
  baseUrl = await new Promise((resolve, reject) => {
    serverProc = spawn(process.execPath, [runnerPath], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'test', TZ: 'Asia/Kolkata' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let errBuf = '';
    const timer = setTimeout(() => reject(new Error(`E2E server timed out. stderr: ${errBuf}`)), 30000);

    serverProc.stdout.on('data', (chunk) => {
      const line = chunk.toString('utf8');
      const m = line.match(/READY (http:\/\/127\.0\.0\.1:\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    serverProc.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
    serverProc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`E2E server exited early (${code}): ${errBuf}`));
    });
  });
});

test.afterAll(async () => {
  if (serverProc && !serverProc.killed) {
    serverProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
  }
});

async function safeEvaluateMetrics(page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await page.waitForLoadState('load', { timeout: 8000 });
      return await page.evaluate(() => ({
        title: document.title,
        overflowPx: document.documentElement.scrollWidth - window.innerWidth,
        cspViolations: window.__musterCspViolations || [],
      }));
    } catch (err) {
      if (!/Execution context was destroyed|navigation/i.test(String(err.message)) || attempt === 2) {
        throw err;
      }
      await page.waitForTimeout(250);
    }
  }
}

test.describe('Ring 8 · Normal-Desktop E2E across all 19 HTML Portals', () => {
  test('discovers all 19 HTML portals in public/', () => {
    expect(PORTALS.length).toBe(19);
  });

  test('every portal loads cleanly at desktop viewport with zero pageerror, zero 5xx, zero CSP violations, and no overflow', async ({ page }) => {
    await page.addInitScript(() => {
      window.__musterCspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__musterCspViolations.push(`${e.violatedDirective}: ${e.blockedURI}`);
      });
    });

    for (const file of PORTALS) {
      const pageErrors = [];
      const server5xx = [];

      const onPageError = (err) => pageErrors.push(err.message);
      const onResponse = (res) => {
        if (res.status() >= 500) server5xx.push(`${res.status()} ${res.url()}`);
      };

      page.on('pageerror', onPageError);
      page.on('response', onResponse);

      try {
        const res = await page.goto(`${baseUrl}/${file}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
        expect(res, `Failed to load /${file}`).toBeTruthy();
        expect(res.status(), `/${file} returned HTTP ${res.status()}`).toBeLessThan(500);

        const metrics = await safeEvaluateMetrics(page);

        expect(pageErrors, `Uncaught pageerror(s) on /${file}: ${pageErrors.join('; ')}`).toEqual([]);
        expect(server5xx, `5xx response(s) on /${file}: ${server5xx.join('; ')}`).toEqual([]);
        expect(metrics.cspViolations, `CSP violation(s) on /${file}: ${metrics.cspViolations.join('; ')}`).toEqual([]);
        expect(metrics.overflowPx, `Horizontal overflow on /${file}: ${metrics.overflowPx}px`).toBeLessThanOrEqual(4);
      } finally {
        page.off('pageerror', onPageError);
        page.off('response', onResponse);
      }
    }
  });

  test('login portal (/index.html) renders accessible sign-in controls and supports keyboard focus', async ({ page }) => {
    await page.goto(`${baseUrl}/index.html`, { waitUntil: 'load' });
    const title = await page.title();
    expect(title.length).toBeGreaterThan(0);

    const inputs = page.locator('input:visible');
    const count = await inputs.count();
    expect(count).toBeGreaterThan(0);

    // Keyboard tab reaches a focusable control cleanly
    await page.keyboard.press('Tab');
    const activeTag = await page.evaluate(() => document.activeElement && document.activeElement.tagName);
    expect(activeTag).toBeTruthy();
  });

  test('/logs.html loads cleanly without event.target.closest TypeError (PATCH_NOTES finding regression)', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${baseUrl}/logs.html`, { waitUntil: 'load', timeout: 15000 });
    expect(errors.filter((m) => m.includes('closest is not a function'))).toEqual([]);
  });
});
