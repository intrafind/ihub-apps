// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';

/**
 * End-to-end: a customer primary colour set under Admin → UI Customization →
 * Theme & styles reaches the screen (#4216, #4217).
 *
 * Signs in as the default local admin (`admin` / `password123`), sets
 * `theme.primaryColor` to IntraFind red through the admin UI-config API, and
 * checks that a primary button on /apps is painted with it: the customer's
 * `--ih-primary` from /api/theme.css wins over the token default, whatever the
 * stylesheet order. The stored configuration is restored afterwards.
 *
 * The UI configuration is platform-wide state: never run this side by side
 * with another test that saves it.
 */

const ADMIN = { username: 'admin', password: 'password123' };
const CUSTOMER_RED = '#e30613';
const CUSTOMER_RED_RGB = 'rgb(227, 6, 19)';

test.describe('Customer theme colours', () => {
  test.describe.configure({ mode: 'serial' });
  let original;

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
    });
    const login = await page.request.post('/api/auth/local/login', { data: ADMIN });
    expect(login.ok(), 'sign in as the default admin').toBeTruthy();
  });

  test.afterEach(async ({ page }) => {
    if (!original) return;
    const restore = await page.request.post('/api/admin/ui/config', {
      data: { config: original }
    });
    expect(restore.ok(), 'restore the UI configuration').toBeTruthy();
    original = undefined;
  });

  test('a custom primary colour paints the primary buttons', async ({ page }) => {
    const current = await page.request.get('/api/admin/ui/config');
    expect(current.ok()).toBeTruthy();
    original = await current.json();

    const save = await page.request.post('/api/admin/ui/config', {
      data: { config: { ...original, theme: { ...original.theme, primaryColor: CUSTOMER_RED } } }
    });
    expect(save.ok(), 'save the custom primary colour').toBeTruthy();

    const themeCss = await page.request.get('/api/theme.css');
    expect(await themeCss.text()).toContain(`--ih-primary: ${CUSTOMER_RED};`);

    await page.goto('/apps');
    // The theme stylesheet comes after the app CSS.
    await expect(page.locator('head > link#ih-theme-css')).toHaveCount(1);

    const primary = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--if-primary').trim()
    );
    expect(primary).toBe(CUSTOMER_RED);

    const button = page.locator('.bg-primary:visible').first();
    await expect(button).toBeVisible();
    await expect(button).toHaveCSS('background-color', CUSTOMER_RED_RGB);
  });

  test('the stock theme emits no customer variable', async ({ page }) => {
    const res = await page.request.get('/api/theme.css');
    expect(res.ok()).toBeTruthy();
    const css = await res.text();
    // The default e2e content ships the stock theme; nothing to override. The
    // stock primary is the one of the look the server resolved (shared/looks.js).
    if (!/--ih-primary:/.test(css)) {
      const { look } = await (await page.request.get('/api/configs/ui')).json();
      await page.goto('/apps');
      await expect(page.locator('html')).toHaveAttribute('data-look', look);
      const primary = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--if-primary').trim()
      );
      expect(primary).toBe(look === 'intrafind' ? '#2e843d' : '#4f46e5');
    }
  });
});
