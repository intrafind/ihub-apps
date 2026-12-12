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
    // Tailwind's CDN script styles the page at runtime. If it did not load (network, integrity check),
    // the page would render unstyled, so stop before overwriting the PNG.
    try {
      await page.waitForFunction(
        () => Boolean(window.tailwind) && getComputedStyle(document.body).fontFamily !== '' &&
          [...document.querySelectorAll('style')].some(s => s.textContent.includes('--tw-')),
        null,
        { timeout: 10000 }
      );
    } catch {
      console.error('not rendered', file, ': Tailwind did not load (cdn.tailwindcss.com or TAILWIND_JS)');
      process.exitCode = 1;
      await page.close();
      continue;
    }
    await page.waitForTimeout(300);
    const out = path.join(DIR, file.replace(/\.html$/, '.png'));
    await page.screenshot({ path: out, fullPage: true });
    console.log('rendered', out);
    await page.close();
  }
  await browser.close();
})();
