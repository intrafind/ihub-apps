// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Workflows tells the admin which workflows use the old node types and
 * therefore no longer start: a notice with their number, a "Legacy" label on each, and on request
 * the list with where each came from, its node types and what starts it or
 * points at it. The editor of such a workflow offers to convert it.
 *
 * iHub ships no legacy workflow any more; the walkthrough stack seeds one
 * (`tests/config/e2e-contents.mjs`). It switches the workflows feature on and back
 * off; it calls no model.
 */

defineWalkthrough({
  name: 'legacy-workflow-notice',
  title: 'See which workflows no longer start',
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
        'The notice says how many workflows use the old node types: they no longer start, the files are still there, and Convert to steps gives a draft of each. Each one is labelled Legacy.'
    });

    // 2 · The list of them, with what points at each.
    await d.click(notice.getByRole('button', { name: t('admin.workflows.legacy.show') }));
    const list = page.locator('#legacy-workflows-list table');
    await expect(list).toBeVisible();
    await expect(list.getByText(t('admin.workflows.legacy.originCustom')).first()).toBeVisible();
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

    // 3 · The editor opens none of them; it offers to convert.
    await page.goto('/admin/workflows/legacy-approval/edit');
    const editorNotice = page.getByTestId('old-workflow-notice');
    await expect(editorNotice).toBeVisible();
    await expect(
      editorNotice.getByRole('button', { name: t('admin.workflows.convert') })
    ).toBeVisible();
    await d.step(3, 'The editor of an old workflow');
    await d.point(editorNotice);
    await d.pause();
    await d.shot({
      slug: '03-editor',
      title: 'An old workflow is converted, not edited',
      description:
        'The editor no longer opens a workflow of nodes and edges. It says why and offers Convert to steps.'
    });

    // 4 · The page people start workflows from offers none of them.
    await page.goto('/workflows');
    await expect(page.getByText(/^(Knowledge Q&A: answer|Wissens-Q&A: aus)/).first()).toBeVisible();
    await expect(
      page.getByText(/^(Research with Approval|Recherche mit Genehmigung)$/)
    ).toHaveCount(0);
    await d.step(4, 'What people can start');
    await d.pause();
    await d.shot(
      {
        slug: '04-workflows',
        title: 'Only workflows built from steps can be started',
        description:
          'The Workflows page lists the workflows made of steps and none of the old ones.'
      },
      { fullPage: true }
    );
  }
});
