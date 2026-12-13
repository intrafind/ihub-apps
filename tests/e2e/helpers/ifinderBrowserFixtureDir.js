// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the shared iFinder browser fixtures live, for the Playwright helper
 * `ifinderBrowserRoutes.js`. In a module of its own because `import.meta`
 * cannot run under jest's CommonJS transform: the unit test of the helper
 * (`tests/unit/client/ifinder-browser-playwright-routes.test.jsx`) replaces
 * this module and loads the helper itself unchanged.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const IFINDER_BROWSER_FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/ifinder-browser'
);
