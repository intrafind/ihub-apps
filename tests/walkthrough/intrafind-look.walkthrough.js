// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin switches iHub to the IntraFind look: Admin → UI Customization →
 * Theme & styles → Look, IntraFind, Save. The apps page, a chat with an answer
 * and the admin pages then show iFinder's green, greys, Lato and shapes, and
 * the account menu offers Enhanced contrast.
 *
 * Since iHub 6 a fresh install already shows the IntraFind look
 * (ihub6-default-look.walkthrough.js); this journey shows the switch from
 * Classic. The play starts from Classic (set through the admin API), and the
 * cleanup puts the stored theme back and deletes the chat.
 */

/** The question of the journey, in the language of the look. */
const QUESTIONS = {
  en: 'What can you help me with?',
  de: 'Wobei kannst du mir helfen?'
};

/** iFinder's green as a browser reports it in a computed style. */
const IFINDER_GREEN_RGB = 'rgb(46, 132, 61)';

/** The `theme` of `ui.json` before the journey changed it, for the cleanup. */
let storedTheme;

/** The computed background colour of an element. */
const backgroundOf = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);

/** The visible copy of a text: the chat also holds a hidden one for screen readers. */
const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

/** Save the UI configuration with another `theme.look`. */
async function saveLook(request, look) {
  const response = await request.get('/api/admin/ui/config');
  if (!response.ok()) throw new Error(`Reading the UI config failed: HTTP ${response.status()}`);
  const config = await response.json();
  const saved = await request.post('/api/admin/ui/config', {
    data: { config: { ...config, theme: { ...(config.theme || {}), look } } }
  });
  if (!saved.ok()) throw new Error(`Saving the look failed: HTTP ${saved.status()}`);
}

defineWalkthrough({
  name: 'intrafind-look',
  title: 'Switch iHub to the IntraFind look',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const chats = await request.get('/api/chats');
    if (chats.ok()) {
      const { items } = await chats.json();
      for (const chat of items) {
        const deleted = await request.delete(`/api/chats/${chat.id}`);
        if (!deleted.ok() && deleted.status() !== 404) {
          throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
        }
      }
    }
    // The play stopped before it read the theme, so it changed nothing.
    if (storedTheme === undefined) return;
    const response = await request.get('/api/admin/ui/config');
    if (!response.ok()) throw new Error(`Reading the UI config failed: HTTP ${response.status()}`);
    const config = await response.json();
    if (storedTheme === null) delete config.theme;
    else config.theme = storedTheme;
    const saved = await request.post('/api/admin/ui/config', { data: { config } });
    if (!saved.ok()) throw new Error(`Restoring the theme failed: HTTP ${saved.status()}`);
    storedTheme = undefined;
  },
  journey: async ({ page, d, look, t }) => {
    const stored = await page.request.get('/api/admin/ui/config');
    expect(stored.ok(), 'read the UI config').toBe(true);
    storedTheme = structuredClone((await stored.json()).theme ?? null);
    await saveLook(page.request, 'classic');

    // 1 · Theme & styles, still Classic.
    await page.goto('/admin/ui?tab=styles');
    await expect(page.locator('html')).toHaveAttribute('data-look', 'classic');
    const lookGroup = page.getByRole('radiogroup', { name: t('admin.ui.styles.look.title') });
    // The admin pages load their code on demand; a cold start takes a while.
    await expect(lookGroup).toBeVisible({ timeout: 20_000 });
    const intrafind = lookGroup.getByRole('radio', {
      name: new RegExp(`^${t('admin.ui.styles.look.intrafind')}`)
    });
    const classic = lookGroup.getByRole('radio', {
      name: new RegExp(`^${t('admin.ui.styles.look.classic')}`)
    });
    await expect(classic).toHaveAttribute('aria-checked', 'true');
    await d.step(1, 'Theme & styles: the look is Classic');
    await d.point(lookGroup);
    await d.pause();
    await d.shot({
      slug: '01-look-classic',
      title: 'The Look choice in Theme & styles',
      description:
        'At the top of Theme & styles, Look offers IntraFind and Classic, each with a light and a dark strip of its colours. Classic is chosen.'
    });

    // 2 · Pick IntraFind; the preview follows.
    await d.step(2, 'Choose IntraFind; the preview shows it');
    await d.click(intrafind);
    await expect(intrafind).toHaveAttribute('aria-checked', 'true');
    const preview = page.getByTestId('look-preview');
    await expect(preview.locator('[data-look="intrafind"]').first()).toBeVisible();
    await preview.scrollIntoViewIfNeeded();
    await d.point(preview);
    await d.pause();
    await d.shot({
      slug: '02-preview',
      title: 'The preview in the IntraFind look',
      description:
        'With IntraFind chosen, the preview shows the primary button in iFinder green, the text in Lato and the IntraFind greys, in light and dark mode.'
    });

    // 3 · Save: the whole page turns IntraFind.
    await d.step(3, 'Save the look');
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });
    await expect(saveBar, 'the save bar offers the change').toBeVisible();
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    const saved = page.getByRole('status').filter({ hasText: t('admin.ui.saved') });
    await expect(saved).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-look', 'intrafind');
    await lookGroup.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-saved',
      title: 'The admin pages in the IntraFind look',
      description:
        'After the save the admin pages switch at once: green for the active tab and the selected look, Lato for every text.'
    });

    // 4 · The apps page.
    await d.step(4, 'The apps page in the IntraFind look');
    await page.goto('/apps');
    await expect(page.locator('html')).toHaveAttribute('data-look', 'intrafind');
    const chatApp = page.getByRole('main').getByRole('button', { name: 'Chat', exact: true });
    await expect(chatApp).toBeVisible();
    const newChat = page
      .getByRole('link', { name: t('sidebar.newChat'), exact: true })
      .filter({ visible: true })
      .first();
    if (look.id !== 'phone') {
      await expect.poll(() => backgroundOf(newChat)).toBe(IFINDER_GREEN_RGB);
    }
    await d.pause();
    await d.shot({
      slug: '04-apps',
      title: 'The apps page',
      description:
        'The apps page with the "New chat" button in iFinder green, app cards with 12 px corners and soft shadows, and the active sidebar entry marked by a green bar on its left.'
    });

    // 5 · A chat with an answer.
    await d.step(5, 'A chat with an answer');
    await d.click(chatApp);
    await expect(page).toHaveURL(/\/apps\/chat$/);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    const question = QUESTIONS[look.language];
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const answer = shown(page, `E2E reply to: ${question} (turn 1)`);
    await expect(answer).toBeVisible({ timeout: 30_000 });
    await d.pause();
    await d.shot({
      slug: '05-chat',
      title: 'A chat in the IntraFind look',
      description:
        'The question and the answer in Lato, the message field with 12 px corners and a green frame while it has the focus.'
    });

    // 6 · Enhanced contrast in the account menu (desktop: the menu sits in the sidebar).
    if (look.id !== 'phone') {
      await d.step(6, 'The account menu offers Enhanced contrast');
      const accountButton = page
        .getByRole('button', { name: new RegExp(t('auth.userMenu')) })
        .filter({ visible: true })
        .first();
      await d.click(accountButton);
      const enhanced = page.getByRole('menuitemcheckbox', {
        name: t('auth.menu.enhancedContrast')
      });
      await expect(enhanced).toBeVisible();
      await expect(enhanced).toHaveAttribute('aria-checked', 'false');
      await d.point(enhanced);
      await d.pause();
      await d.shot({
        slug: '06-enhanced-contrast',
        title: 'Enhanced contrast in the account menu',
        description:
          'The account menu has an "Enhanced contrast" entry. It makes text and borders darker, the focus ring wider and links underlined; the choice stays in this browser.'
      });

      // 7 · Switch it on: darker text and borders, wider focus ring.
      await d.step(7, 'Switch on Enhanced contrast');
      await d.click(enhanced);
      await expect(enhanced).toHaveAttribute('aria-checked', 'true');
      await expect(page.locator('html')).toHaveAttribute('data-contrast', 'more');
      await page.keyboard.press('Escape');
      await d.pause();
      await d.shot({
        slug: '07-enhanced-contrast-on',
        title: 'The chat with enhanced contrast',
        description:
          'With Enhanced contrast on, text is near black (7:1 or more), the borders of the message field and other controls are darker, and the focus ring is 3 px wide.'
      });
      // The choice is the browser's; leave the next look on standard contrast.
      await page.evaluate(() => window.localStorage.setItem('ih-contrast', 'standard'));
    }
  }
});
