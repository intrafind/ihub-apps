// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { clearOutput } from './walkthroughKit.js';

/**
 * `globalSetup` of the walkthrough (`playwright.ifinder-walkthrough.config.js`):
 * once per run, before any test, remove the screens, manifest and video of an
 * earlier run, so the output holds only what this run made.
 */
export default function walkthroughGlobalSetup() {
  clearOutput();
}
