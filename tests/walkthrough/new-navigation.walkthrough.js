// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The new navigation (#4230, #4231): the home page with its starter cards, the
 * rail and the Chat panel; the panel hidden and shown again; the Administration
 * item of the rail, whose panel is the admin navigation. On a phone the rail
 * and the panel open as a drawer from the top bar.
 *
 * Signed in as the default local admin, so the rail has its Administration item.
 */

defineWalkthrough({
  name: 'new-navigation',
  title: 'The new navigation',
  looks: ['phone', 'dark', 'de'],
  journey: async ({ page, d, look, t }) => {
    const phone = look.id === 'phone';
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // 1 · Home: greeting, the default app's input, then the starter cards.
    await page.goto('/');
    const appsCard = page.getByRole('region', { name: t('startPage.cards.apps.title') });
    await expect(appsCard).toBeVisible();
    await expect(
      page.getByRole('region', { name: t('startPage.cards.recent.title') })
    ).toBeVisible();
    await d.step(1, 'Home: your apps and recent chats in starter cards');
    await d.point(appsCard);
    await d.pause();
    await d.shot({
      slug: '01-home',
      title: 'Home with starter cards',
      description: phone
        ? 'On a phone a slim top bar has the menu button and the brand; below the greeting and the chat input come the Apps and Recent chats cards.'
        : 'The rail on the left (Home is current), the Chat panel with New chat, apps and recents, and on the page the greeting, the chat input and the Apps and Recent chats cards.'
    });

    if (phone) {
      // 2 · The drawer: compact rail and the Chat panel.
      await d.step(2, 'The menu button opens the rail and the panel');
      await d.click(page.getByRole('button', { name: t('sidebar.openMenu') }));
      const drawer = page.getByRole('dialog', { name: t('shell.drawer.label') });
      await expect(drawer).toBeVisible();
      await d.pause();
      await d.shot({
        slug: '02-drawer',
        title: 'The navigation drawer',
        description:
          'The drawer holds the compact rail (Home, Chat, Tasks, Library, Administration, Help, account) and the Chat panel; the page behind is dimmed.'
      });

      // 3 · Administration from the drawer's rail.
      await d.step(3, 'Open the Administration from the rail');
      await d.click(drawer.getByRole('link', { name: t('shell.rail.admin') }));
      await expect(page).toHaveURL(/\/admin$/);
      await expect(drawer).toBeHidden();
      await d.click(page.getByRole('button', { name: t('sidebar.openMenu') }));
      await expect(
        drawer.getByRole('navigation', { name: t('admin.sidebar.navLabel') })
      ).toBeVisible();
      await d.pause();
      await d.shot({
        slug: '03-admin-drawer',
        title: 'The admin navigation in the drawer',
        description:
          'In the admin the drawer shows the admin navigation as its panel, with the admin search on top; Administration is the current rail item.'
      });
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      return;
    }

    // 2 · Hide the panel.
    const panel = page.getByTestId('area-panel');
    await d.step(2, 'Hide the panel for more room');
    await d.click(page.getByRole('button', { name: t('shell.panel.hide') }));
    await expect(panel).toBeHidden();
    const show = page.getByRole('button', { name: t('shell.panel.show') });
    await expect(show).toBeVisible();
    await d.point(show);
    await d.pause();
    await d.shot({
      slug: '02-panel-hidden',
      title: 'The panel hidden',
      description:
        'With the panel hidden only the rail stays; "Show panel" at the top of the page brings the panel back. iHub remembers the choice.'
    });

    // 3 · Show it again.
    await d.step(3, 'Show the panel again');
    await d.click(show);
    await expect(panel).toBeVisible();
    await d.pause();

    // 4 · Administration in the same shell.
    await d.step(4, 'Administration uses the same frame');
    const rail = page.getByRole('navigation', { name: t('shell.rail.label') });
    await d.click(rail.getByRole('link', { name: t('shell.rail.admin') }));
    await expect(page).toHaveURL(/\/admin$/);
    const adminNav = page.getByRole('navigation', { name: t('admin.sidebar.navLabel') });
    await expect(adminNav).toBeVisible();
    await expect(rail.getByRole('link', { name: t('shell.rail.admin') })).toHaveAttribute(
      'aria-current',
      'page'
    );
    await d.point(adminNav);
    await d.pause();
    await d.shot({
      slug: '04-admin',
      title: 'The admin in the same frame',
      description:
        'Administration is the current rail item; the panel is now the admin navigation with the admin search, and the overview fills the page.'
    });
  }
});
