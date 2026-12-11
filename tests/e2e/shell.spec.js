// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';

/**
 * The app shell (#4230): the family rail marks the current area, the area panel
 * hides (and is then `inert`) and shows again with the choice remembered, F6
 * cycles rail → panel → page, the skip link comes first, the admin lives in the
 * same shell, and at 390 px the navigation is a focus-trapped drawer.
 * Signs in as the default local admin (`admin` / `password123`).
 */

const ADMIN = { username: 'admin', password: 'password123' };

async function signIn(page) {
  await page.addInitScript(() => {
    window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
    window.sessionStorage.setItem('setup_skipped', '1');
  });
  const login = await page.request.post('/api/auth/local/login', { data: ADMIN });
  expect(login.ok(), 'sign in as the default admin').toBeTruthy();
}

const rail = page => page.getByRole('navigation', { name: 'Product navigation' });

/** The F6 region holding the focus. */
const focusedRegion = page =>
  page.evaluate(() => document.activeElement?.closest('[data-f6-region]')?.dataset.f6Region);

test.describe('the app shell', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test('the rail marks the area of each route', async ({ page }) => {
    for (const [path, name] of [
      ['/', 'Home'],
      ['/apps', 'Chat'],
      ['/admin', 'Administration']
    ]) {
      await page.goto(path);
      await expect(rail(page).getByRole('link', { name, exact: true })).toHaveAttribute(
        'aria-current',
        'page'
      );
    }
  });

  test('the skip link is the first stop, and F6 cycles rail → panel → page', async ({ page }) => {
    await page.goto('/apps');
    await expect(page.getByTestId('area-panel')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();

    const seen = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('F6');
      seen.push(await focusedRegion(page));
    }
    expect(seen).toEqual(['rail', 'panel', 'main', 'rail']);
    await page.keyboard.press('Shift+F6');
    expect(await focusedRegion(page)).toBe('main');
  });

  test('a hidden panel is inert and stays hidden after a reload', async ({ page }) => {
    await page.goto('/apps');
    const panel = page.getByTestId('area-panel');
    await page.getByRole('button', { name: 'Hide panel' }).click();
    await expect(panel).toBeHidden();
    await expect(panel).toHaveAttribute('inert', '');
    await expect(page.getByRole('button', { name: 'Show panel' })).toBeFocused();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Show panel' })).toBeVisible();
    await expect(panel).toBeHidden();
    await page.getByRole('button', { name: 'Show panel' }).click();
    await expect(panel).toBeVisible();
  });

  test('the admin uses the same shell, with its navigation as the panel and Cmd+K', async ({
    page
  }) => {
    await page.goto('/admin');
    await expect(rail(page)).toBeVisible();
    const adminNav = page.getByRole('navigation', { name: 'Admin navigation' });
    await expect(adminNav).toBeVisible();
    await adminNav.getByRole('link', { name: 'Models' }).click();
    await expect(page).toHaveURL(/\/admin\/models/);
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByPlaceholder('Search pages, actions, entities...')).toBeVisible();
  });

  test('at 390 px the navigation is a drawer that traps the focus and closes on Escape', async ({
    page
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/apps');
    await expect(rail(page)).toBeHidden();
    const menu = page.getByRole('button', { name: 'Open navigation' });
    await menu.click();
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await expect(drawer).toBeVisible();
    for (let i = 0; i < 30; i++) await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(menu).toBeFocused();
  });
});
