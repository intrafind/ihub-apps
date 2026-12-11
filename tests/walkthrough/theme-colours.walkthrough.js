// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin gives iHub a brand colour: Admin → UI Customization → Theme &
 * styles, the primary colour, the text contrast checks under the colours
 * (`ThemeContrastChecks`), Save. The apps page and a chat then show the new
 * primary colour on the primary button, the active navigation and links.
 *
 * On the way the admin tries a pale yellow first, which fails the contrast
 * check and shows the warning, before setting the brand red.
 *
 * The cleanup puts the theme back through the same admin API the page saves
 * with (`/api/admin/ui/config`), so every look starts from the stock theme.
 */

/** A colour that fails contrast: white text on it is unreadable. */
const PALE_YELLOW = '#f5d90a';
/** The brand colour the admin keeps. */
const BRAND_RED = '#e30613';
/** The brand colour as a browser reports it in a computed style. */
const BRAND_RED_RGB = 'rgb(227, 6, 19)';

/** The `theme` of `ui.json` before the journey changed it, for the cleanup. */
let stockTheme;

/**
 * Replace a colour field's value key by key. The field cannot be emptied first:
 * an empty value falls back to the stock colour, so the text is typed over the
 * selected old value.
 */
const typeColour = async (d, field, colour) => {
  await d.click(field);
  await field.selectText();
  await field.pressSequentially(colour, { delay: 80 });
};

/** The computed background colour of an element. */
const backgroundOf = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);

defineWalkthrough({
  name: 'theme-colours',
  title: 'Give iHub your brand colour',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    // The play stopped before it read the theme, so it changed nothing.
    if (stockTheme === undefined) return;
    const response = await request.get('/api/admin/ui/config');
    if (!response.ok()) throw new Error(`Reading the UI config failed: HTTP ${response.status()}`);
    const config = await response.json();
    if (stockTheme === null) delete config.theme;
    else config.theme = stockTheme;
    const saved = await request.post('/api/admin/ui/config', { data: { config } });
    if (!saved.ok()) throw new Error(`Restoring the theme failed: HTTP ${saved.status()}`);
    stockTheme = undefined;
  },
  journey: async ({ page, d, t }) => {
    const stored = await page.request.get('/api/admin/ui/config');
    expect(stored.ok(), 'read the UI config').toBe(true);
    stockTheme = structuredClone((await stored.json()).theme ?? null);

    // 1 · Admin → UI Customization → Theme & styles.
    await page.goto('/admin/ui');
    const stylesTab = page.getByRole('tab', { name: t('admin.ui.tabs.themeAndStyles') });
    await expect(stylesTab).toBeVisible();
    await d.step(1, 'Open Theme & styles in UI Customization');
    await d.click(stylesTab);
    await expect(page).toHaveURL(/\/admin\/ui\?tab=styles$/);
    const primaryField = page.locator('#theme-color-primaryColor');
    // Classic shows the shipped #4f46e5; the IntraFind look (on in the test stack)
    // leaves the field empty and shows its own green as the placeholder.
    await expect(primaryField).toHaveValue(/^(#4f46e5)?$/);
    const contrast = page.getByRole('region', { name: t('admin.ui.styles.contrast.title') });
    await expect(contrast).toBeVisible();
    await expect(
      contrast.getByText(t('admin.ui.styles.contrast.pass'), { exact: true })
    ).toHaveCount(6);
    await d.pause();
    await d.shot({
      slug: '01-theme-and-styles',
      title: 'Theme & styles',
      description:
        'The theme colours of light and dark mode, the primary colour first, with the stock colour of the look.'
    });

    // 2 · A pale yellow fails the contrast check.
    await d.step(2, 'A pale primary colour gets a contrast warning');
    await typeColour(d, primaryField, PALE_YELLOW);
    await expect(primaryField).toHaveValue(PALE_YELLOW);
    const warning = contrast.getByText(t('admin.ui.styles.contrast.warningTitle'));
    await expect(warning).toBeVisible();
    await expect(
      contrast.getByText(t('admin.ui.styles.contrast.fail'), { exact: true }).first()
    ).toBeVisible();
    await contrast.scrollIntoViewIfNeeded();
    await d.point(warning);
    await d.pause();
    await d.shot({
      slug: '02-contrast-warning',
      title: 'A contrast warning',
      description: `With the pale yellow ${PALE_YELLOW} the text contrast section warns that some text may be hard to read and lists each pair below 4.5:1 as "Too low".`
    });

    // 3 · The brand red passes.
    await d.step(3, 'Set the brand colour; the checks pass');
    await primaryField.scrollIntoViewIfNeeded();
    await typeColour(d, primaryField, BRAND_RED);
    await expect(primaryField).toHaveValue(BRAND_RED);
    await expect(warning).toBeHidden();
    await expect(
      contrast.getByText(t('admin.ui.styles.contrast.fail'), { exact: true })
    ).toHaveCount(0);
    await contrast.scrollIntoViewIfNeeded();
    await d.point(contrast);
    await d.pause();
    await d.shot({
      slug: '03-contrast-passes',
      title: 'The brand colour passes',
      description: `With the brand red ${BRAND_RED} every text contrast check reads "Readable", and the warning is gone.`
    });

    // 4 · Save.
    await d.step(4, 'Save the theme');
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });
    await expect(saveBar, 'the save bar offers the colour change').toBeVisible();
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    const saved = page.getByRole('status').filter({ hasText: t('admin.ui.saved') });
    await expect(saved).toBeVisible();
    await saved.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '04-saved',
      title: 'The theme is saved',
      description:
        'The page confirms the save; the admin pages already show the new primary colour.'
    });

    // 5 · The apps page in the brand colour.
    await d.step(5, 'The apps page shows the brand colour');
    await page.goto('/apps');
    const chatApp = page.getByRole('main').getByRole('button', { name: 'Chat', exact: true });
    await expect(chatApp).toBeVisible();
    const newChat = page
      .getByRole('link', { name: t('sidebar.newChat'), exact: true })
      .filter({ visible: true })
      .first();
    await expect.poll(() => backgroundOf(newChat)).toBe(BRAND_RED_RGB);
    await d.point(newChat);
    await d.pause();
    await d.shot({
      slug: '05-apps-page',
      title: 'The apps page in the brand colour',
      description:
        'The "New chat" button, the active "Browse all apps" entry and the "All apps" and "All chats" links are in the brand red.'
    });

    // 6 · A chat in the brand colour.
    await d.step(6, 'A chat shows the brand colour too');
    await d.click(chatApp);
    await expect(page).toHaveURL(/\/apps\/chat$/);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeVisible();
    await expect.poll(() => backgroundOf(newChat)).toBe(BRAND_RED_RGB);
    await d.pause();
    await d.shot({
      slug: '06-chat',
      title: 'A chat in the brand colour',
      description:
        'In the Chat app the "New chat" button, the active "Chat" entry in the sidebar and the outline of the message field are in the brand red.'
    });
  }
});
