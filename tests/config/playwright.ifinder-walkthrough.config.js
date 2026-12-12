// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { defineConfig, devices } from '@playwright/test';
import suite from './playwright.ifinder.config.js';

/**
 * The walkthrough of the iFinder project browser (`tests/e2e-ifinder/
 * walkthrough.spec.js`): clean screenshots for testers and stakeholders and a
 * how-to video for end users, made on the stack of the real-server suite
 * (`playwright.ifinder.config.js`, same server, stand-in and ports). Run with
 * `npm run test:e2e:ifinder:walkthrough`; the output lands in
 * `tests/e2e-ifinder/walkthrough-output/` (gitignored):
 *
 * - `screens/NN-slug.png` and `manifest.json` (file, step, title, description,
 *   viewport, theme, language of each screen);
 * - `video/ifinder-browser-walkthrough.webm` (and `.mp4` when ffmpeg is on the
 *   PATH), a short Undo clip, a clip of a kept search edited later
 *   (`ifinder-browser-saved-search`), a short clip of the folders
 *   (`ifinder-browser-folders`), and `video/chapters.json`.
 *
 * One project, `walkthrough`: the root deployment only, a desktop viewport of
 * 1440×900. The specs open their own browser contexts (phone width, dark mode,
 * German, the recorded one) from it. The suite's projects `root` and `subpath`
 * never run the walkthrough, and this config runs nothing else.
 */
export default defineConfig({
  ...suite,
  testMatch: 'walkthrough.spec.js',
  testIgnore: [],
  // Recording waits a few seconds per step on purpose.
  timeout: 4 * 60 * 1000,
  reporter: [['list']],
  // Not the suite's output directory: Playwright empties it at the start of a
  // run, and the CI job uploads the suite's after both ran.
  outputDir: '../e2e-ifinder/walkthrough-output/test-results',
  globalSetup: '../e2e-ifinder/helpers/walkthroughGlobalSetup.js',
  projects: [
    {
      name: 'walkthrough',
      metadata: { basePath: '' },
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
        // A step that cannot happen fails instead of waiting for the test's timeout.
        actionTimeout: 15 * 1000,
        navigationTimeout: 30 * 1000,
        launchOptions: process.env.PW_CHROMIUM_PATH
          ? { executablePath: process.env.PW_CHROMIUM_PATH }
          : {}
      }
    }
  ]
});
