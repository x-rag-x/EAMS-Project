'use strict';

/** Draws every email format with made-up values into dev/docs/mail-formats/. Sends nothing. Run: node scripts/render-mail-formats.js */
const fs = require('fs');
const path = require('path');
const { SAMPLES } = require('../services/mail/formats');

(async () => {
  const { chromium } = require('playwright');
  const out = path.join(__dirname, '..', 'dev', 'docs', 'mail-formats');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 680, height: 400 }, deviceScaleFactor: 1.5 });
  for (const [i, [name, format, sample]] of SAMPLES.entries()) {
    await page.setContent(format(sample).html);
    await page.screenshot({ path: path.join(out, `${String(i + 1).padStart(2, '0')}-${name}.png`), fullPage: true });
  }
  await browser.close();
  console.log(`${SAMPLES.length} formats drawn in ${out}`);
})().catch(err => { console.error(err.message); process.exit(1); });
