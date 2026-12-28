// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import { DEMO_ADMIN } from '../config/demo-credentials.mjs';

/**
 * The Notifications page (`/notifications`) on a deployment under a path prefix (`/ihub`), run by the subpath
 * suite (`playwright.subpath.config.js`, the production build behind a proxy that answers only
 * under the prefix).
 *
 * A route the pre-paint script of client/index.html does not know is taken for the base path on a
 * cold load, and the page then asks `/notifications/api/...` and shows "Unable to connect to the
 * server". So the page is loaded cold under the prefix; every request it makes must stay under
 * the prefix and be answered. The root deployment is loaded cold in
 * tests/e2e-agents/notifications.spec.js.
 */

const BASE = (process.env.CRAWL_BASE_PATH || '').replace(/\/$/, '');
const ADMIN = DEMO_ADMIN;

test.skip(!BASE, 'Runs only against a deployment under a prefix: npm run test:e2e:subpath');

/**
 * Records what must not happen on a page under a prefix: a request of the app that leaves the
 * prefix, a request the server refuses, an uncaught error.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} origin - The origin of the deployment
 * @returns {string[]} The problems, filled while the page runs
 */
function watchRequests(page, origin) {
  const problems = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== origin) return;
    if (url.pathname !== BASE && !url.pathname.startsWith(`${BASE}/`)) {
      problems.push(`${request.method()} ${url.pathname} ignores the base path ${BASE}`);
    }
  });
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin === origin && response.status() >= 400) {
      problems.push(`${response.request().method()} ${url.pathname} answered ${response.status()}`);
    }
  });
  page.on('pageerror', error => problems.push(`uncaught: ${error.message}`));
  return problems;
}

test.describe('Notifications under the base path', () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(() => {
      window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
    });
    const login = await context.request.post(`${BASE}/api/auth/local/login`, { data: ADMIN });
    expect(login.ok()).toBeTruthy();
  });

  test('a cold load of /notifications stays under the base path', async ({ page, baseURL }) => {
    const problems = watchRequests(page, new URL(baseURL).origin);

    await page.goto(`${BASE}/notifications`);
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
    await expect(page.getByTestId('notifications-history')).toBeVisible();
    await expect(page.getByText('Unable to connect to the server')).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe(`${BASE}/notifications`);
    // The panel of the bell links to the page under the prefix.
    await page.getByTestId('notification-bell').filter({ visible: true }).first().click();
    await expect(
      page.getByTestId('notification-panel').getByRole('link', { name: 'Show all notifications' })
    ).toHaveAttribute('href', `${BASE}/notifications`);
    await page.waitForLoadState('networkidle');
    expect(problems, 'the cold load of the Notifications page').toEqual([]);
  });
});
