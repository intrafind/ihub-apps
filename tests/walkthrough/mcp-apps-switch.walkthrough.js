// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin switches off the interactive views (MCP Apps) of one integration:
 * Admin → Integrations → draw.io → Settings → "Show the server's interactive
 * views in the chat". It starts with what the definition says (on) and is
 * stored only once changed. The cleanup puts the shipped setting back.
 */

/** The installation as it was before the play, for the cleanup. */
let original = null;

defineWalkthrough({
  name: 'mcp-apps-switch',
  title: 'Switch off interactive views for one integration',
  cleanup: async ({ request }) => {
    if (!original) return;
    const response = await request.put('/api/admin/integrations/installed/drawio', {
      data: {
        definition: 'mcp/drawio',
        enabled: original.enabled,
        values: original.values || {},
        auth: original.auth || { mode: 'none' },
        actions: original.actions,
        apps: null
      }
    });
    if (!response.ok()) throw new Error(`Restoring draw.io failed: HTTP ${response.status()}`);
    original = null;
  },
  journey: async ({ page, d, t }) => {
    const before = await page.request.get('/api/admin/integrations/installed/drawio');
    expect(before.ok(), `read draw.io: HTTP ${before.status()}`).toBe(true);
    original = (await before.json()).instance;

    // 1 · The switch, on as the definition says.
    await page.goto('/admin/integrations/drawio?tab=settings');
    const box = page.getByLabel(t('admin.integrationCatalog.wizard.apps'));
    await expect(box).toBeVisible({ timeout: 20_000 });
    await expect(box).toBeChecked();
    await box.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'draw.io settings: interactive views on');
    await d.point(box);
    await d.shot({
      slug: '01-switch-on',
      title: 'Interactive views of the draw.io integration',
      description:
        "Admin → Integrations → draw.io → Settings has the checkbox Show the server's interactive views in the chat, checked as the integration ships, with a line on what it does."
    });

    // 2 · Switch it off and save.
    await d.step(2, 'Switch it off and save');
    await d.click(box);
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect
      .poll(async () => {
        const response = await page.request.get('/api/admin/integrations/installed/drawio');
        return JSON.stringify((await response.json()).instance?.apps ?? null);
      })
      .toBe('{"enabled":false}');
    await page.reload();
    const after = page.getByLabel(t('admin.integrationCatalog.wizard.apps'));
    await expect(after).not.toBeChecked({ timeout: 20_000 });
    await after.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(after);
    await d.pause();
    await d.shot({
      slug: '02-switch-off',
      title: 'Interactive views switched off',
      description:
        "After Save and a reload the checkbox is cleared: the chat shows this integration's answers as text only."
    });
  }
});
