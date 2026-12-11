// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin takes a customer's iFinder colours into iHub: Admin → UI
 * Customization → Theme & styles → Import iFinder theme. They paste the
 * customer's `custom-overrides.scss`, see which values iHub takes and which it
 * skips (a `url()` background), the contrast warning (a focus colour too pale
 * for the white page), the preview, then Apply and Save. The apps page then
 * shows the customer's blue.
 *
 * The walkthrough stack runs with the internal switch on
 * (IHUB_FEATURES__INTRAFIND_LOOK=true, tests/config/e2e-server.mjs), which
 * the import needs. The play starts from the IntraFind look without an import
 * (set through the admin API); the cleanup puts the stored theme back.
 */

/** A customer's iFinder theme file, as the theme project holds it. */
const CUSTOMER_THEME = `// Customer theme for iFinder (searchbar-theme/app/theme/css/custom-overrides.scss)
:root {
  --ifs-primary-color: hsla(205, 100%, 30%, 1);
  --ifs-primary-color__hover: hsla(205, 100%, 25%, 1);
  --ifs-primary-color__active: hsla(205, 100%, 21%, 1);
  --ifs-primary-color-light: hsla(205, 60%, 95%, 1);
  --ifs-primary-color-light__active: hsla(205, 50%, 84%, 1);
  --ifs-grey-50: hsla(210, 12%, 96%, 1);
  --ifs-grey-100: hsla(210, 10%, 88%, 1);
  --ifs-grey-500: hsla(213, 9%, 44%, 1);
  --ifs-grey-700: hsla(214, 14%, 25%, 1);
  --ifs-grey__lightest: var(--ifs-grey-50);
  --ifs-border-color: var(--ifs-grey-100);
  --ifs-control-border-color: var(--ifs-grey-500);
  --ifs-font-color__standard: var(--ifs-grey-700);
  --ifs-font-color__primary: var(--ifs-primary-color);
  --ifs-focus-color: hsl(205, 70%, 75%);
  --ifs-tab-color: var(--ifs-primary-color);
  --ifs-font__standard: LatoLatinWeb, Arial, Helvetica, sans-serif;
  --ifs-page-color-background: url('/assets/paper-texture.png');
}
`;

/** The customer's blue, hsla(205, 100%, 30%, 1), as a browser reports it. */
const CUSTOMER_BLUE_RGB = 'rgb(0, 89, 153)';

/** The `theme` of `ui.json` before the journey changed it, for the cleanup. */
let storedTheme;

/** The computed background colour of an element. */
const backgroundOf = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);

/** Save the UI configuration with another theme. */
async function saveTheme(request, theme) {
  const response = await request.get('/api/admin/ui/config');
  if (!response.ok()) throw new Error(`Reading the UI config failed: HTTP ${response.status()}`);
  const config = await response.json();
  const saved = await request.post('/api/admin/ui/config', {
    data: { config: { ...config, theme } }
  });
  if (!saved.ok()) throw new Error(`Saving the theme failed: HTTP ${saved.status()}`);
}

defineWalkthrough({
  name: 'ifinder-theme-import',
  title: 'Import your iFinder theme',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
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
  journey: async ({ page, d, t }) => {
    const stored = await page.request.get('/api/admin/ui/config');
    expect(stored.ok(), 'read the UI config').toBe(true);
    storedTheme = structuredClone((await stored.json()).theme ?? null);
    const start = { ...(storedTheme || {}), look: 'intrafind' };
    delete start.imported;
    await saveTheme(page.request, start);

    // 1 · Theme & styles: the import section.
    await page.goto('/admin/ui?tab=styles');
    const section = page.getByTestId('ifinder-theme-import');
    // The admin pages load their code on demand; a cold start takes a while.
    await expect(section).toBeVisible({ timeout: 20_000 });
    await d.step(1, 'Theme & styles: Import iFinder theme');
    const open = section.getByRole('button', {
      name: t('admin.ui.styles.ifinderImport.open'),
      exact: true
    });
    await section.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.click(open);
    const field = section.getByLabel(t('admin.ui.styles.ifinderImport.pasteLabel'));
    await expect(field).toBeVisible();
    // Typed key by key the file would take a minute of video: paste it.
    await field.fill(CUSTOMER_THEME);
    await field.evaluate(el => el.scrollTo(0, 0));
    await d.point(field);
    await d.pause();
    await d.shot({
      slug: '01-paste',
      title: 'Paste the iFinder theme file',
      description:
        "Under Import iFinder theme, the admin pastes the customer's custom-overrides.scss. Upload file takes a .scss or .css file of up to 512 KB instead."
    });

    // 2 · Check: what iHub takes and what it skips.
    await d.step(2, 'Check the values: taken and skipped');
    await d.click(
      section.getByRole('button', { name: t('admin.ui.styles.ifinderImport.check'), exact: true })
    );
    const result = section.getByTestId('ifinder-import-result');
    await expect(result).toBeVisible();
    const skipped = section.getByTestId('ifinder-import-skipped');
    await expect(skipped).toContainText('--ifs-page-color-background');
    await expect(skipped).toContainText(t('admin.ui.styles.ifinderImport.reason.forbidden'));
    // Start at the buttons, so the list's heading shows above it.
    await section
      .getByRole('button', { name: t('admin.ui.styles.ifinderImport.check'), exact: true })
      .evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.point(skipped);
    await d.pause();
    await d.shot({
      slug: '02-checked',
      title: 'The values iHub takes and the skipped one',
      description:
        'iHub lists each value it takes with a swatch, the iHub token and the iFinder token. References such as var(--ifs-grey-700) are resolved. The url() background is skipped with its reason.'
    });

    // 3 · Contrast warning and preview.
    await d.step(3, 'Contrast warning and preview');
    const contrast = section.getByTestId('ifinder-import-contrast');
    await expect(contrast).toContainText('--if-focus');
    const preview = section.getByTestId('ifinder-import-preview');
    await expect(preview).toBeVisible();
    await contrast.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(preview);
    await d.pause();
    await d.shot({
      slug: '03-preview',
      title: 'Contrast warning and preview',
      description:
        "The customer's pale focus colour would be hard to see on the white page, so iHub keeps its own focus ring. The preview shows the customer's blue, tint and greys in light mode."
    });

    // 4 · Apply, then Save.
    await d.step(4, 'Apply and save');
    await d.click(
      section.getByRole('button', { name: t('admin.ui.styles.ifinderImport.apply'), exact: true })
    );
    const status = section.getByTestId('ifinder-import-status');
    await expect(status).toBeVisible();
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });
    await expect(saveBar, 'the save bar offers the change').toBeVisible();
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    const saved = page.getByRole('status').filter({ hasText: t('admin.ui.saved') });
    await expect(saved).toBeVisible();
    const config = await (await page.request.get('/api/admin/ui/config')).json();
    expect(config.theme.imported.tokens['--if-primary']).toBe('hsla(205, 100%, 30%, 1)');
    expect(config.theme.imported.tokens['--if-focus']).toBeUndefined();
    await section.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.point(status);
    await d.pause();
    await d.shot({
      slug: '04-saved',
      title: 'The import is saved',
      description:
        'After Apply and Save, Theme & styles shows how many values were imported, with Remove import to undo it and Import another iFinder theme to replace it.'
    });

    // 5 · The apps page in the customer's colours.
    await d.step(5, "The apps page in the customer's colours");
    await page.goto('/apps');
    const newChat = page
      .getByRole('link', { name: t('sidebar.newChat'), exact: true })
      .filter({ visible: true })
      .first();
    await expect(newChat).toBeVisible();
    const dark = await page.evaluate(() => document.documentElement.dataset.theme === 'dark');
    // The primary applies in both modes; dark mode keeps its own page colours.
    await expect.poll(() => backgroundOf(newChat)).toBe(CUSTOMER_BLUE_RGB);
    await d.pause();
    await d.shot({
      slug: '05-apps',
      title: "The apps page in the customer's colours",
      description: dark
        ? "In dark mode the New chat button and the active marker use the customer's blue; page and text keep iHub's dark colours, because iFinder has no dark mode."
        : "The New chat button, the active marker and the tints use the customer's blue, and text and borders the customer's greys."
    });
  }
});
