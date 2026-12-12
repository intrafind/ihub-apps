// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { defineConfig, devices } from '@playwright/test';
import { PUBLIC_URL, SUBPATH, SUBPATH_URL } from './ifinder-e2e-scenario.mjs';

/**
 * The real-server iFinder browser suite (`tests/e2e-ifinder/`): a project page
 * and the admin project editor add iFinder documents through the browser
 * (search, select, review, add, outcome, Undo) against the real iHub server,
 * which talks over HTTP to the iFinder stand-in of the golden tests. Nothing
 * in the browser is mocked. The stack (`ifinder-e2e-server.mjs`) runs on its
 * own ports and contents directory (`contents-e2e-ifinder`, recreated on every
 * run) and serves the production build of the client: build it first
 * (`cd client && NODE_ENV=production npm run build`). Run with
 * `npm run test:e2e:ifinder`.
 *
 * Two projects, one server: `root` at `/` on {@link PUBLIC_URL}, and `subpath`
 * under `/ihub` on a port of its own ({@link SUBPATH_URL}), where the stack's
 * proxy plays the reverse proxy and answers nothing outside the prefix, so a
 * request that drops it fails. A spec reads the prefix from
 * `testInfo.project.metadata.basePath`.
 *
 * The walkthrough (`walkthrough.spec.js`: screens and a how-to video) is not
 * part of this run; it is the project `walkthrough` of
 * `playwright.ifinder-walkthrough.config.js`, on the same stack.
 *
 * One worker and no retries: the specs share one server and one stand-in
 * (whose index some of them change for a moment), and a retry would hide the
 * flakiness the suite is there to surface.
 */

const chromium = {
  ...devices['Desktop Chrome'],
  viewport: { width: 1366, height: 768 },
  // An environment whose Chromium is not the one this Playwright expects.
  launchOptions: process.env.PW_CHROMIUM_PATH
    ? { executablePath: process.env.PW_CHROMIUM_PATH }
    : {}
};

export default defineConfig({
  testDir: '../e2e-ifinder',
  testMatch: '*.spec.js',
  // The walkthrough (screens and video) has its own config and project:
  // playwright.ifinder-walkthrough.config.js, `npm run test:e2e:ifinder:walkthrough`.
  testIgnore: 'walkthrough.spec.js',
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  fullyParallel: false,
  timeout: 90 * 1000,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: '../e2e-ifinder/playwright-report' }]
  ],
  // Its own output directory: Playwright empties it at the start of a run, and
  // other suites may be running from this checkout at the same time.
  outputDir: '../e2e-ifinder/test-results',
  use: {
    baseURL: PUBLIC_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  projects: [
    { name: 'root', use: chromium, metadata: { basePath: '' } },
    {
      name: 'subpath',
      use: { ...chromium, baseURL: SUBPATH_URL },
      metadata: { basePath: SUBPATH }
    }
  ],
  webServer: {
    command: 'node tests/config/ifinder-e2e-server.mjs',
    cwd: '../..',
    url: `${PUBLIC_URL}/api/health`,
    // Locally a stack started by hand (`node tests/config/ifinder-e2e-server.mjs`)
    // is reused between runs; every spec resets the stand-in first. Never in CI.
    reuseExistingServer: !process.env.CI,
    timeout: 180 * 1000,
    // SIGTERM, not Playwright's default SIGKILL: the stack stops the server it
    // started and removes its temporary app root.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10 * 1000 }
  }
});
