// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { defineConfig, devices } from '@playwright/test';

/**
 * The looks suite (`tests/e2e/looks.spec.js`): it saves `theme.look` for the
 * whole platform, so it runs alone, with one worker, on its own server, ports
 * and contents directory (`contents-e2e-looks`, recreated on every run), with
 * the internal switch `features.intrafindLook` on. Run with
 * `npm run test:e2e:looks`.
 */
const SERVER_PORT = Number(process.env.E2E_LOOKS_SERVER_PORT) || 3084;
const CLIENT_PORT = Number(process.env.E2E_LOOKS_CLIENT_PORT) || 5184;
const LLM_PORT = Number(process.env.E2E_LOOKS_LLM_PORT) || 8984;

export default defineConfig({
  testDir: '../e2e',
  testMatch: 'looks.spec.js',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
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
      E2E_CONTENTS_DIR: 'contents-e2e-looks',
      E2E_FRESH_CONTENTS: '1',
      E2E_SERVER_PORT: String(SERVER_PORT),
      E2E_CLIENT_PORT: String(CLIENT_PORT),
      E2E_LLM_PORT: String(LLM_PORT),
      IHUB_FEATURES__INTRAFIND_LOOK: 'true'
    },
    url: `http://localhost:${CLIENT_PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180 * 1000
  }
});
