#!/usr/bin/env node
'use strict';

const { chromium, devices } = require('@playwright/test');

const rawArg = process.argv[2] || '';
const baseUrl = (process.env.MOBILE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const targetUrl = /^https?:\/\//i.test(rawArg)
  ? rawArg
  : baseUrl + (rawArg ? (rawArg.startsWith('/') ? rawArg : '/' + rawArg) : '/');

const customDevice = process.env.MOBILE_DEVICE;
const profile = customDevice && devices[customDevice]
  ? devices[customDevice]
  : {
      ...devices['iPhone 13'],
      viewport: { width: 390, height: 844 },
      defaultBrowserType: 'chromium'
    };

async function main() {
  const { width, height } = profile.viewport || { width: 390, height: 844 };
  const browser = await chromium.launch({
    headless: false,
    args: [`--window-size=${width + 24},${height + 90}`]
  });

  const context = await browser.newContext({
    ...profile,
    // Keep desktop Chromium compatible with WebKit device descriptors
    defaultBrowserType: undefined
  });
  const page = await context.newPage();

  const shutdown = async () => {
    await browser.close().catch(() => {});
    process.exit(0);
  };

  browser.on('disconnected', () => process.exit(0));
  context.on('close', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`Opening mobile view (${width}x${height}${customDevice ? `, ${customDevice}` : ''}) -> ${targetUrl}`);
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
}

main().catch((err) => {
  console.error('Failed to open mobile browser:', err.message || err);
  process.exit(1);
});
