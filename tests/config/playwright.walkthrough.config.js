// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { defineConfig, devices } from '@playwright/test';

/**
 * The walkthroughs (`tests/walkthrough/*.walkthrough.js`): screens and a short
 * video of a change, for the pull request that makes it (`docs/walkthroughs.md`,
 * the kit is `tests/walkthrough/kit.js`). Run with `npm run test:walkthrough`,
 * or one journey with `npm run test:walkthrough -- tests/walkthrough/<file>`.
 * The output lands in `tests/walkthrough/output/<journey>/` (git-ignored);
 * `.github/workflows/walkthrough.yml` uploads it as the pull request's artifact.
 *
 * The stack is the end-to-end one (`tests/config/e2e-server.mjs`: the dev
 * server, raised rate limits, the local model stub, so a chat turn runs
 * without a model key) on its own ports and its own contents directory
 * (`contents-e2e-walkthrough`), recreated on every run so the screens show a
 * fresh install and do not depend on what an earlier run left. It can run next
 * to the default suite.
 *
 * Chromium only, one worker, no retries: a walkthrough that does not run
 * through is a finding, not something to retry. Recording pauses on purpose,
 * so the timeout is generous.
 */
const SERVER_PORT = Number(process.env.E2E_WALKTHROUGH_SERVER_PORT) || 3087;
const CLIENT_PORT = Number(process.env.E2E_WALKTHROUGH_CLIENT_PORT) || 5187;
const LLM_PORT = Number(process.env.E2E_WALKTHROUGH_LLM_PORT) || 8987;
// An MCP App with an interactive view (tests/config/e2e-mcp-app-stub.mjs).
const MCP_APP_PORT = Number(process.env.E2E_WALKTHROUGH_MCP_APP_PORT) || 8988;

export default defineConfig({
  testDir: '../walkthrough',
  testMatch: '**/*.walkthrough.js',
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  // A journey plays once per look and once more, slowly, for the video.
  timeout: 4 * 60 * 1000,
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],
  // Inside the uploaded output, so a failure's trace and screenshot travel with
  // the screens. Playwright empties this directory, not its parent, at the start.
  outputDir: '../walkthrough/output/test-results',
  use: {
    baseURL: `http://localhost:${CLIENT_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
        // A step that cannot happen fails instead of waiting for the test's timeout.
        actionTimeout: 15 * 1000,
        navigationTimeout: 30 * 1000,
        // An environment whose Chromium is not the one this Playwright expects
        // (PW_CHROMIUM_PATH names the executable).
        ...(process.env.PW_CHROMIUM_PATH && {
          launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH }
        })
      }
    }
  ],
  webServer: {
    command: 'node tests/config/e2e-server.mjs',
    cwd: '../..',
    env: {
      E2E_CONTENTS_DIR: 'contents-e2e-walkthrough',
      E2E_FRESH_CONTENTS: '1',
      E2E_SERVER_PORT: String(SERVER_PORT),
      E2E_CLIENT_PORT: String(CLIENT_PORT),
      E2E_LLM_PORT: String(LLM_PORT),
      E2E_MCP_APP_PORT: String(MCP_APP_PORT)
    },
    // Ready once the API answers through the client's public port (the Vite proxy).
    url: `http://localhost:${CLIENT_PORT}/api/health`,
    // Always a fresh stack: a reused one would show what other runs left behind.
    reuseExistingServer: false,
    timeout: 180 * 1000
  }
});
