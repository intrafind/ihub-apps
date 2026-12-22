// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The index of the app editor moves the editor to a group. Only the editor
 * scrolls: the admin navigation and the rest of the shell stay in place.
 */

/** Every element around the editor's scroller, and the page itself, that is scrolled. */
const scrolledShell = page =>
  page.evaluate(() => {
    const scrolled = [];
    for (
      let element = document.getElementById('admin-main-content')?.parentElement;
      element;
      element = element.parentElement
    ) {
      if (element.scrollTop !== 0) scrolled.push(`${element.tagName}: ${element.scrollTop}`);
    }
    return scrolled;
  });

defineWalkthrough({
  name: 'app-editor-index',
  title: 'The index of the app editor moves only the editor',
  video: false,
  journey: async ({ page, d, t }) => {
    await page.goto('/admin/apps/chat');
    const index = page.getByRole('navigation', { name: t('admin.apps.edit.jump') });
    const entry = index.getByRole('button', { name: t('admin.apps.edit.groups.userSettings') });
    await expect(entry).toBeVisible();

    await d.step(1, 'Choose "What users can change" in the index');
    await d.click(entry);
    const header = page.locator('#app-group-userSettings-header');
    await expect(header).toBeFocused();
    await expect(header).toBeInViewport();
    expect(await scrolledShell(page)).toEqual([]);
    await d.pause();
    await d.shot({
      slug: '01-what-users-can-change',
      title: 'The editor shows "What users can change"',
      description:
        'The editor has moved to the group, and the admin navigation on the left is still in place, down to the bottom of the window.'
    });
  }
});
