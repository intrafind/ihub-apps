// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Three small fixes a user meets on the apps page and in links:
 *
 * - the app search ignores spaces around the words (#4383);
 * - a link to an app that does not exist shows the 404 page (#4386);
 * - a link to a chat that does not exist says so and opens a new chat (#4387).
 *
 * A fresh installation's apps are enough; no model is called.
 */

const UNKNOWN_CHAT = 'chat-00000000-0000-0000-0000-000000000000';

defineWalkthrough({
  name: 'unknown-links-and-app-search',
  title: 'App search with stray spaces, and links to unknown apps and chats',
  looks: ['de'],
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // 1 · A search with spaces around the words still finds the app.
    await page.goto('/apps');
    const search = page.getByRole('textbox', { name: t('apps.searchApps'), exact: true });
    await expect(search).toBeVisible();
    await search.fill('  chat  ');
    await expect(
      page
        .getByRole('list', { name: t('apps.appsList') })
        .getByRole('listitem')
        .first()
    ).toBeVisible();
    await d.step(1, 'The app search ignores spaces around the words');
    await d.point(search);
    await d.pause();
    await d.shot({
      slug: '01-search-with-spaces',
      title: 'App search with spaces around the word',
      description:
        'A search for "  chat  " with spaces, for example after copy and paste, lists the same apps as a search for "chat".'
    });

    // 2 · An unknown app is the 404 page, with a way home.
    await page.goto('/apps/this-app-does-not-exist');
    const home = page.getByRole('link', { name: t('errors.notFound.returnHome') });
    await expect(home).toBeVisible();
    await d.step(2, 'A link to an unknown app shows the 404 page');
    await d.point(home);
    await d.pause();
    await d.shot({
      slug: '02-unknown-app',
      title: 'Link to an app that does not exist',
      description:
        'The page says that it could not be found and offers Return Home, instead of an error with a Retry button that cannot help.'
    });

    // 3 · An unknown chat says so and opens a new chat.
    await page.goto(`/apps/chat/c/${UNKNOWN_CHAT}`);
    const toast = page.getByTestId('toast').filter({ hasText: t('pages.appChat.chatNotFound') });
    await expect(toast).toBeVisible();
    await expect(page).toHaveURL(/\/apps\/chat$/);
    await d.step(3, 'A link to an unknown chat says so and opens a new chat');
    await d.point(toast);
    await d.pause();
    await d.shot({
      slug: '03-unknown-chat',
      title: 'Link to a chat that does not exist',
      description:
        'A message says that the chat was not found, and a new chat opens under the app instead of an empty chat under the unknown link.'
    });
  }
});
