// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * "iHub 6" (#4229): the IntraFind look is the standard. A fresh install opens
 * in it without any switch: the apps page, a chat whose answer has its header
 * and thumbs, and Theme & styles with IntraFind chosen. Then an install with
 * custom CSS, as the upgrade leaves it (`V276__intrafind_look.js`: the CSS
 * kept, `theme.look: "classic"`, `theme.lookSetBy: "migration"`): it shows Classic, and Theme & styles says why
 * and how to switch; the admin checks the CSS and switches.
 *
 * That install is seeded through the admin API in the journey, and the
 * cleanup puts the stored `theme` and `customStyles` back and deletes the chat.
 */

/** The question of the journey, in the language of the look. */
const QUESTIONS = {
  en: 'What can you help me with?',
  de: 'Wobei kannst du mir helfen?'
};

/** Custom CSS as a 5.x install might carry it: a painted header. */
const CUSTOM_CSS = 'header { border-bottom: 3px solid #003557; }';

/** iFinder's green as a browser reports it in a computed style. */
const IFINDER_GREEN_RGB = 'rgb(46, 132, 61)';

/** `theme` and `customStyles` of `ui.json` before the journey, for the cleanup. */
let stored;

/** The visible copy of a text: the chat also holds a hidden one for screen readers. */
const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

/** The computed background colour of an element. */
const backgroundOf = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);

/**
 * Read the UI configuration, change it and save it through the admin API.
 *
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {(config: Object) => Object} change - Returns the configuration to save
 */
async function updateUiConfig(request, change) {
  const response = await request.get('/api/admin/ui/config');
  if (!response.ok()) throw new Error(`Reading the UI config failed: HTTP ${response.status()}`);
  const saved = await request.post('/api/admin/ui/config', {
    data: { config: change(await response.json()) }
  });
  if (!saved.ok()) throw new Error(`Saving the UI config failed: HTTP ${saved.status()}`);
}

defineWalkthrough({
  name: 'ihub6-default-look',
  title: 'iHub 6: the IntraFind look is the standard',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    // The configuration goes back even when a chat cannot be deleted: the
    // next journey on this server expects a fresh install.
    try {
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
    } finally {
      // The play stopped before it read the configuration, so it changed nothing.
      if (stored !== undefined) {
        await updateUiConfig(request, config => {
          const restored = { ...config };
          for (const key of ['theme', 'customStyles']) {
            if (stored[key] === null) delete restored[key];
            else restored[key] = stored[key];
          }
          return restored;
        });
        stored = undefined;
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const before = await page.request.get('/api/admin/ui/config');
    expect(before.ok(), 'read the UI config').toBe(true);
    const config = await before.json();
    stored = {
      theme: structuredClone(config.theme ?? null),
      customStyles: structuredClone(config.customStyles ?? null)
    };
    expect(config.theme?.look, 'a fresh install has no theme.look').toBeUndefined();

    // 1 · The apps page of a fresh install.
    await d.step(1, 'A fresh install opens in the IntraFind look');
    await page.goto('/apps');
    await expect(page.locator('html')).toHaveAttribute('data-look', 'intrafind');
    const chatApp = page.getByRole('main').getByRole('button', { name: 'Chat', exact: true });
    await expect(chatApp).toBeVisible();
    const newChat = page
      .getByRole('link', { name: t('sidebar.newChat'), exact: true })
      .filter({ visible: true })
      .first();
    await expect.poll(() => backgroundOf(newChat)).toBe(IFINDER_GREEN_RGB);
    await d.point(newChat);
    await d.pause();
    await d.shot({
      slug: '01-apps',
      title: 'The apps page of a fresh install',
      description:
        'Without any setting, the apps page shows the IntraFind look: "New chat" in iFinder green, Lato, app cards with 12 px corners.'
    });

    // 2 · A chat: the answer with its header and thumbs.
    await d.step(2, 'Answers come with their header and thumbs');
    await d.click(chatApp);
    await expect(page).toHaveURL(/\/apps\/chat$/);
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    const question = QUESTIONS[look.language];
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    await expect(shown(page, `E2E reply to: ${question} (turn 1)`)).toBeVisible({
      timeout: 30_000
    });
    const toolbar = page
      .getByRole('toolbar', { name: t('chatMessage.toolbar.label') })
      .filter({ visible: true })
      .last();
    const up = toolbar.getByRole('button', { name: t('feedback.helpful'), exact: true });
    await expect(up).toBeVisible();
    await expect(
      toolbar.getByRole('button', { name: t('feedback.notHelpful'), exact: true })
    ).toBeVisible();
    await page.mouse.move(5, 5);
    await d.point(toolbar);
    await d.pause();
    await d.shot({
      slug: '02-chat',
      title: 'A chat with an answer',
      description:
        'Under the answer: the toolbar with copy, thumbs up and thumbs down; no star rating.'
    });

    // 3 · Theme & styles: IntraFind is chosen, nothing to switch.
    await d.step(3, 'Theme & styles: IntraFind is the look');
    await page.goto('/admin/ui?tab=styles');
    const lookGroup = page.getByRole('radiogroup', { name: t('admin.ui.styles.look.title') });
    // The admin pages load their code on demand; a cold start takes a while.
    await expect(lookGroup).toBeVisible({ timeout: 20_000 });
    const intrafind = lookGroup.getByRole('radio', {
      name: new RegExp(`^${t('admin.ui.styles.look.intrafind')}`)
    });
    await expect(intrafind).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('look-custom-css-hint')).toHaveCount(0);
    await d.point(lookGroup);
    await d.pause();
    await d.shot({
      slug: '03-admin-look',
      title: 'Theme & styles of a fresh install',
      description:
        'The admin page in the IntraFind look; under Look, IntraFind is chosen. Classic stays one click away.'
    });

    // 4 · An install with custom CSS, as the upgrade leaves it.
    await d.step(4, 'An install with custom CSS stays on Classic');
    await updateUiConfig(page.request, current => ({
      ...current,
      theme: { ...(current.theme || {}), look: 'classic', lookSetBy: 'migration' },
      customStyles: { ...(current.customStyles || {}), css: CUSTOM_CSS }
    }));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-look', 'classic');
    const hint = page.getByTestId('look-custom-css-hint');
    await expect(hint).toBeVisible({ timeout: 20_000 });
    await expect(hint).toContainText(t('admin.ui.styles.look.customCssHint').slice(0, 40));
    await hint.scrollIntoViewIfNeeded();
    await d.point(hint);
    await d.pause();
    await d.shot({
      slug: '04-classic-hint',
      title: 'Classic because of custom CSS',
      description:
        'After the upgrade an install with custom CSS shows the Classic look. Under Look a note says why, and how to switch once the CSS is checked.'
    });

    // 5 · The custom CSS to check.
    await d.step(5, 'Check the custom CSS');
    await d.click(hint.getByRole('button', { name: t('admin.ui.styles.look.customCssShow') }));
    const cssField = page.getByRole('textbox').filter({ hasText: CUSTOM_CSS }).first();
    await expect(page.getByText(CUSTOM_CSS).first()).toBeVisible();
    await d.point(cssField);
    await d.pause();
    await d.shot({
      slug: '05-custom-css',
      title: 'The custom CSS',
      description:
        'Show custom CSS opens the Custom CSS section with the CSS the install keeps, untouched by the upgrade.'
    });

    // 6 · Switch to IntraFind and save.
    await d.step(6, 'Switch to IntraFind and save');
    await d.click(page.getByRole('button', { name: t('theme.title') }));
    await expect(lookGroup).toBeVisible();
    await d.click(intrafind);
    await expect(intrafind).toHaveAttribute('aria-checked', 'true');
    await expect(hint).toHaveCount(0);
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });
    await expect(saveBar, 'the save bar offers the change').toBeVisible();
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect(page.getByRole('status').filter({ hasText: t('admin.ui.saved') })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-look', 'intrafind');
    await lookGroup.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '06-switched',
      title: 'Switched to IntraFind',
      description:
        'With IntraFind chosen and saved, the note is gone and the page shows the IntraFind look; the custom CSS still applies.'
    });
  }
});
