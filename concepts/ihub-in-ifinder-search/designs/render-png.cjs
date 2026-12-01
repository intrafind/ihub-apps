// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// Renders every *.html mockup in this folder to a PNG with the same base name:
// 1280 px wide viewport, device scale factor 2, full page.
//
//   node concepts/ihub-in-ifinder-search/designs/render-png.cjs [prefix]
//
// The mockups load Tailwind from cdn.tailwindcss.com with an SRI hash. Where
// Chromium has no network (or the CDN sends no CORS header), point
// TAILWIND_JS at a local copy of https://cdn.tailwindcss.com/3.4.16 and the
// request is answered from that file instead.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const LOCAL_TAILWIND = process.env.TAILWIND_JS;
const prefix = process.argv[2];

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const files = fs.readdirSync(DIR).filter(f => f.endsWith('.html') && (!prefix || f.startsWith(prefix)));
  for (const file of files) {
    const page = await context.newPage();
    if (LOCAL_TAILWIND) {
      await page.route('https://cdn.tailwindcss.com/**', route =>
        route.fulfill({
          path: LOCAL_TAILWIND,
          contentType: 'application/javascript',
          headers: { 'Access-Control-Allow-Origin': '*' }
        })
      );
    }
    await page.goto('file://' + path.join(DIR, file));
    await page.waitForTimeout(700);
    const out = path.join(DIR, file.replace(/\.html$/, '.png'));
    await page.screenshot({ path: out, fullPage: true });
    console.log('rendered', out);
    await page.close();
  }
  await browser.close();
})();
