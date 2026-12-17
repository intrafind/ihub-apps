#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Takes a screenshot for the documentation or the release notes, the same way every time:
 * 1600 × 1000 pixels, light theme, English, signed in as the default local admin, with the
 * first-visit disclaimer and the demo-account warning out of the way.
 *
 * Run it against the seeded e2e server, which has demo content and a local model stub and
 * needs no model key:
 *
 *   E2E_CONTENTS_DIR=contents-e2e-shots node tests/config/e2e-server.mjs   # in another shell
 *   node scripts/docs-screenshot.mjs --url /admin/groups --out docs/assets/screenshots/admin-groups.png
 *
 * Options:
 *   --url <path>         page to open (required), relative to --base
 *   --out <file.png>     where to write the PNG (required)
 *   --base <url>         default http://localhost:5173 (or DOCS_SCREENSHOT_BASE_URL)
 *   --selector <css>     crop to this element (with --pad pixels around it, default 16)
 *   --clip x,y,w,h       crop to this rectangle instead
 *   --full-page          the whole scrollable page
 *   --width / --height   viewport, default 1600 × 1000
 *   --theme dark         dark theme instead of light
 *   --lang de            interface language, default en
 *   --user name:pass     sign in as another local user (default: the demo admin, password
 *                        from IHUB_DEMO_ADMIN_PASSWORD); --anonymous signs in as nobody
 *   --action <file.mjs>  module whose default export `async (page) => {}` runs after the page
 *                        loaded: open a menu, type into the chat, hover a chip
 *   --wait <ms>          extra wait before the shot, default 600
 *
 * CHROMIUM_EXECUTABLE points Playwright at a browser binary when its own is not installed.
 * Rules for what to capture and how: docs/documentation-guidelines.md#screenshots.
 */

import { DEMO_ADMIN } from '../tests/config/demo-credentials.mjs';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values: opts } = parseArgs({
  options: {
    url: { type: 'string' },
    out: { type: 'string' },
    base: {
      type: 'string',
      default: process.env.DOCS_SCREENSHOT_BASE_URL || 'http://localhost:5173'
    },
    selector: { type: 'string' },
    pad: { type: 'string', default: '16' },
    clip: { type: 'string' },
    'full-page': { type: 'boolean', default: false },
    width: { type: 'string', default: '1600' },
    height: { type: 'string', default: '1000' },
    theme: { type: 'string', default: 'light' },
    lang: { type: 'string', default: 'en' },
    user: { type: 'string', default: `admin:${DEMO_ADMIN.password}` },
    anonymous: { type: 'boolean', default: false },
    action: { type: 'string' },
    wait: { type: 'string', default: '600' }
  }
});

if (!opts.url || !opts.out) {
  console.error('Usage: node scripts/docs-screenshot.mjs --url <path> --out <file.png> [options]');
  process.exit(2);
}

const browser = await chromium.launch(
  process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}
);
try {
  const context = await browser.newContext({
    baseURL: opts.base,
    viewport: { width: Number(opts.width), height: Number(opts.height) },
    deviceScaleFactor: 1,
    locale: opts.lang,
    colorScheme: opts.theme === 'dark' ? 'dark' : 'light'
  });
  await context.addInitScript(
    ({ theme, lang }) => {
      localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
      localStorage.setItem('ih-dark-mode', theme === 'dark' ? 'dark' : 'light');
      localStorage.setItem('i18nextLng', lang);
      sessionStorage.setItem('ihub.admin.demoAccountsAlertDismissed', 'true');
    },
    { theme: opts.theme, lang: opts.lang }
  );

  if (!opts.anonymous) {
    // Only the first colon separates them: a password may hold one.
    const separator = opts.user.indexOf(':');
    const username = opts.user.slice(0, separator);
    const password = opts.user.slice(separator + 1);
    const login = await context.request.post('/api/auth/local/login', {
      data: { username, password }
    });
    if (!login.ok()) throw new Error(`Sign-in as ${username} failed: HTTP ${login.status()}`);
  }

  const page = await context.newPage();
  await page.goto(opts.url);
  await page.waitForLoadState('networkidle');

  if (opts.action) {
    const { default: action } = await import(pathToFileURL(path.resolve(opts.action)).href);
    await action(page);
    await page.waitForLoadState('networkidle');
  }
  await page.waitForTimeout(Number(opts.wait));

  mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
  const shot = { path: opts.out, animations: 'disabled', caret: 'hide' };
  if (opts.selector) {
    const target = page.locator(opts.selector).first();
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (!box) throw new Error(`No visible element for ${opts.selector}`);
    const pad = Number(opts.pad);
    const viewport = page.viewportSize();
    const x = Math.max(0, box.x - pad);
    const y = Math.max(0, box.y - pad);
    shot.clip = {
      x,
      y,
      width: Math.min(viewport.width - x, box.width + 2 * pad),
      height: Math.min(viewport.height - y, box.height + 2 * pad)
    };
  } else if (opts.clip) {
    const [x, y, width, height] = opts.clip.split(',').map(Number);
    shot.clip = { x, y, width, height };
  } else if (opts['full-page']) {
    shot.fullPage = true;
  }
  await page.screenshot(shot);
  console.log(`Wrote ${opts.out}`);
} finally {
  await browser.close();
}
