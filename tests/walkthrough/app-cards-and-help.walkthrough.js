// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough, signInByApi, USER } from './kit.js';

/**
 * The apps page with the new app cards (#4242), then Help as a user without
 * admin rights sees it: Help in the account menu opens the user guide at
 * `/help`, with its contents and search. Last, an administrator's switch for
 * Help under Admin → Features.
 *
 * Signed in as the default local user (no admin rights) until the last step,
 * which signs in as the default local admin.
 */

defineWalkthrough({
  name: 'app-cards-and-help',
  title: 'App cards and Help in the account menu',
  looks: ['phone', 'dark', 'de'],
  user: USER,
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

    // 2 · The account menu of a user without admin rights, with Help.
    await d.step(2, 'The account menu has Help for every user');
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
    await expect(menu.getByRole('menuitem', { name: t('auth.menu.adminPanel') })).toHaveCount(0);
    const help = menu.getByRole('menuitem', { name: t('auth.menu.help') });
    await expect(help).toBeVisible();
    await d.point(help);
    await d.pause();
    await d.shot({
      slug: '02-account-menu-help',
      title: 'Help in the account menu',
      description:
        'The account menu of a user without admin rights, opened from the bottom of the sidebar: Usage, Help and Sign Out.'
    });

    // 3 · Help opens the user guide inside the app.
    await d.step(3, 'Help opens the user guide');
    await d.click(help);
    await expect(page).toHaveURL(/\/help(\/|$)/);
    const title = page.getByRole('heading', { level: 1 });
    await expect(title).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-help',
      title: 'Help: the user guide',
      description: look.isMobile
        ? 'Help opens the user guide in the app. The contents are behind the Contents button; the search sits at the top.'
        : 'Help opens the user guide in the app, next to the sidebar: the Help pages on the left, the search at the top, the sections of the page on the right.'
    });

    // 4 · Search finds the answer in the Help pages.
    await d.step(4, 'Search the Help pages');
    const search = page.getByRole('combobox', { name: t('help.searchLabel') });
    await d.click(search);
    await search.fill('favorite');
    const results = page.getByRole('listbox', { name: t('admin.docs.searchResults') });
    await expect(results).toBeVisible();
    await expect(results.getByRole('option').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-help-search',
      title: 'Search in Help',
      description: 'The search lists the sections of the Help pages that contain the words.'
    });

    // 5 · The administrator's switch: Admin → Features → Help.
    await d.step(5, 'Administrators can turn Help off');
    await signInByApi(page.context(), ADMIN);
    await page.goto('/admin/features');
    const helpSwitch = page.getByRole('switch', {
      name: look.language === 'de' ? 'Hilfe' : 'Help',
      exact: true
    });
    await expect(helpSwitch).toBeVisible();
    await helpSwitch.scrollIntoViewIfNeeded();
    await d.point(helpSwitch);
    await d.pause();
    await d.shot({
      slug: '05-features-help',
      title: 'The switch for Help',
      description:
        'Admin → Features → Help is on by default. Turned off, Help disappears from the account menu.'
    });
  }
});
