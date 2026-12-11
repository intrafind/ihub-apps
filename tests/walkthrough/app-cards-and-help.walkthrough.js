// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The apps page with the new app cards (#4242), then the account menu of the
 * sidebar, which offers Help (Admin → Documentation) to full admins.
 *
 * Signed in as the default local admin, so the account menu has Help.
 */

defineWalkthrough({
  name: 'app-cards-and-help',
  title: 'App cards and Help in the account menu',
  looks: ['phone', 'dark', 'de'],
  journey: async ({ page, d, look, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // 1 · The apps page: one card per app.
    await page.goto('/apps');
    const list = page.getByRole('list', { name: t('apps.appsList') });
    const chatApp = list.getByRole('link', { name: 'Chat', exact: true });
    await expect(chatApp).toBeVisible();
    await d.step(1, 'The apps page shows a card per app');
    await d.point(chatApp);
    await d.pause();
    await d.shot({
      slug: '01-app-cards',
      title: 'The apps page with the new cards',
      description: look.isMobile
        ? 'On a phone the cards sit in one column: the icon tile in the app colour, the name, two lines of description and the star.'
        : 'The cards sit in three columns: the icon tile in the app colour, the name, two lines of description, and the star on the right.'
    });

    // 2 · The account menu, with Help for the admin.
    await d.step(2, 'The account menu has Help for administrators');
    let menuScope = page;
    if (look.isMobile) {
      // On a phone the sidebar is a drawer behind the menu button.
      await d.click(page.getByRole('button', { name: t('sidebar.openMenu') }));
      menuScope = page.getByRole('dialog', { name: t('sidebar.navigation') });
      await expect(menuScope).toBeVisible();
    }
    const account = menuScope
      .getByRole('button', { name: new RegExp(`^${t('auth.userMenu')}`) })
      .filter({ visible: true })
      .first();
    await d.click(account);
    const menu = page.getByRole('menu', { name: t('auth.userMenu') });
    await expect(menu).toBeVisible();
    const help = menu.getByRole('menuitem', { name: t('auth.menu.help') });
    await expect(help).toBeVisible();
    await d.point(help);
    await d.pause();
    await d.shot({
      slug: '02-account-menu-help',
      title: 'Help in the account menu',
      description:
        'The account menu opened from the bottom of the sidebar: Usage, Admin Panel, Help and Sign Out. Help opens the documentation.'
    });

    // 3 · Help opens the documentation in the admin.
    await d.step(3, 'Help opens the documentation');
    await d.click(help);
    await expect(page).toHaveURL(/\/admin\/docs/);
    await d.pause();
    await d.shot({
      slug: '03-documentation',
      title: 'The documentation',
      description: 'Help leads to Admin → Documentation.'
    });
  }
});
