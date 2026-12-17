// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Workflows tells the admin which workflows still use the old node
 * types: a notice with their number, a "Legacy" label on each, and on request
 * the list with where each came from, its node types and what starts it or
 * points at it.
 *
 * The shipped workflows of a fresh installation are mostly legacy files, so
 * the journey needs no fixture. It switches the workflows feature on and back
 * off; it calls no model.
 */

defineWalkthrough({
  name: 'legacy-workflow-notice',
  title: 'See which workflows use the old node types',
  looks: ['de'],
  cleanup: async ({ request }) => {
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    expect(
      (await page.request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);

    // 1 · The notice and the labels.
    await page.goto('/admin/workflows');
    const notice = page.locator('section[aria-labelledby="legacy-workflows-heading"]');
    await expect(notice).toBeVisible();
    await expect(
      page.getByText(t('admin.workflows.legacy.chip'), { exact: true }).first()
    ).toBeVisible();
    await d.step(1, 'The notice on the workflow list');
    await d.point(notice);
    await d.pause();
    await d.shot({
      slug: '01-notice',
      title: 'Workflows on the old node types',
      description:
        'The notice says how many workflows use the old node types: they run as before, and stop when the old engine is removed. Each one is labelled Legacy.'
    });

    // 2 · The list of them, with what points at each.
    await d.click(notice.getByRole('button', { name: t('admin.workflows.legacy.show') }));
    const list = page.locator('#legacy-workflows-list table');
    await expect(list).toBeVisible();
    await expect(list.getByText(t('admin.workflows.legacy.originDefault')).first()).toBeVisible();
    await expect(list.getByText(t('admin.workflows.legacy.chatTool')).first()).toBeVisible();
    await d.step(2, 'What uses them');
    await d.point(list);
    await d.pause();
    await d.shot(
      {
        slug: '02-list',
        title: 'Where they come from and what uses them',
        description:
          'Each legacy workflow with its origin, the old node types it uses, and what starts it or points at it: schedules, webhooks, the chat tool and apps.'
      },
      { fullPage: true }
    );
  }
});
