// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';

/**
 * End-to-end: the index of the app editor moves the editor to a section, and
 * only the editor's pane scrolls. The admin navigation and the rest of the
 * shell stay in place.
 */

const ADMIN = { username: 'admin', password: 'password123' };

test('jumping to a section scrolls only the editor', async ({ page, context }) => {
  await context.addInitScript(() => {
    window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
  });
  const login = await context.request.post('/api/auth/local/login', { data: ADMIN });
  expect(login.ok(), 'sign in as the default admin').toBeTruthy();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/admin/apps/chat');
  await page
    .getByRole('navigation', { name: 'Jump to section' })
    .getByRole('button', { name: 'What users can change' })
    .click();

  const header = page.locator('#app-group-userSettings-header');
  await expect(header).toBeFocused();
  await expect(header).toBeInViewport();

  // Every element around the pane, and the page itself, that is scrolled.
  const scrolled = await page.evaluate(() => {
    const found = [];
    let element = document.getElementById('admin-main-content').parentElement;
    for (; element; element = element.parentElement) {
      if (element.scrollTop !== 0) found.push(`${element.tagName}: ${element.scrollTop}`);
    }
    return found;
  });
  expect(scrolled).toEqual([]);
});
