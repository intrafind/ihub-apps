// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The preview feature **Presentations from scripts** under Admin → Features.
 * Switched on, it offers the skill `pptx-script` and its tool
 * `create_pptx_script`, which builds a deck from a PptxGenJS script the model
 * writes, beside the usual slide plan. The deck itself is a downloaded file,
 * so the journey shows where an admin switches the feature on.
 *
 * The cleanup switches the feature off, as a fresh install has it.
 */

const FEATURE = 'pptxScripts';

defineWalkthrough({
  name: 'pptx-scripts-feature',
  title: 'Presentations from scripts: the preview feature',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', { data: { [FEATURE]: false } });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
    if (!off.ok()) throw new Error(`Switching the feature off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });

    // 1 · Admin → Features: the preview feature, off.
    await page.goto('/admin/features');
    const toggle = page.locator(`[aria-labelledby="feature-name-${FEATURE}"]`);
    const name = page.locator(`#feature-name-${FEATURE}`);
    await expect(name).toBeVisible({ timeout: 20_000 });
    await name.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'The preview feature Presentations from scripts');
    await d.point(name);
    await d.pause();
    await d.shot({
      slug: '01-feature-off',
      title: 'The preview feature Presentations from scripts',
      description:
        'Admin → Features lists Presentations from scripts under Preview, off by default. Its text says that the model writes a PptxGenJS script for the deck, that the script runs on this server with limits, and that this is no full sandbox.'
    });

    // 2 · Switch it on and save.
    await d.step(2, 'Switch it on and save');
    await d.click(toggle);
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect(saveBar).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await name.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(toggle);
    await d.pause();
    await d.shot({
      slug: '02-feature-on',
      title: 'Presentations from scripts switched on',
      description:
        'Saved and on: apps that may create presentations now also offer the skill that builds a deck from a script, to test beside the usual slide plan.'
    });
  }
});
