'use strict';

/**
 * tests/08-browser-e2e/playwright.config.js
 * Locked Decision #3: Chromium only, normal desktop viewports ONLY (1366x768 & 1280x720).
 * Zero mobile, zero tablet, zero ultrawide.
 */

const fs = require('fs');
const { defineConfig } = require('@playwright/test');

const explicitExe = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const useExplicit = explicitExe && fs.existsSync(explicitExe);

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: /.*\.spec\.js$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45000,
  outputDir: '../_artifacts/e2e-results',
  use: {
    browserName: 'chromium',
    headless: true,
    launchOptions: {
      ...(useExplicit ? { executablePath: explicitExe } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop-primary-1366x768',
      use: { viewport: { width: 1366, height: 768 } },
    },
    {
      name: 'desktop-standard-1280x720',
      // Functional & phone-fit specs already cover behavior once at 1366x768; re-run only the 19-portal layout sweep at 1280x720.
      testMatch: /portals-desktop\.spec\.js$/,
      use: { viewport: { width: 1280, height: 720 } },
    },
  ],
});
