// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin turns a workflow on the old node types into one made of steps:
 * Admin → Workflows → Convert to steps opens a draft in the step editor, with
 * a report that says for each old node what it became and what is left to
 * do. Create saves the draft as a new workflow; the old one stays as it is.
 *
 * The journey converts "Research with Approval", a legacy workflow the
 * walkthrough stack seeds (`tests/config/e2e-contents.mjs`). It calls no model. The cleanup deletes the new
 * workflow and switches the feature off.
 */

const SOURCE = 'legacy-approval';
const DRAFT = `${SOURCE}-steps`;

defineWalkthrough({
  name: 'convert-workflow',
  title: 'Convert a workflow on the old node types into steps',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${DRAFT}`);
    if (removed.status() === 401) return;
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    expect(
      (await page.request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await page.request.delete(`/api/workflows/${DRAFT}`);

    // 1 · The old workflow offers to convert itself.
    await page.goto('/admin/workflows');
    const row = page.getByRole('row').filter({ hasText: SOURCE });
    await expect(row).toBeVisible();
    await d.click(row.getByRole('button', { name: t('common.moreActions') }));
    const convert = page.getByRole('menuitem', { name: t('admin.workflows.convert') });
    await expect(convert).toBeVisible();
    await d.step(1, 'Convert to steps');
    await d.point(convert);
    await d.pause();
    await d.shot({
      slug: '01-action',
      title: 'Convert to steps',
      description:
        'A workflow on the old node types has Convert to steps in its actions. It opens a draft; nothing is saved yet.'
    });

    // 2 · The draft, with what each old node became.
    await d.click(convert);
    await expect(page).toHaveURL(/\/admin\/workflows\/new\/edit\?convert=legacy-approval$/);
    const report = page.getByTestId('convert-report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    await expect(report.getByTestId('convert-report-row').first()).toBeVisible();
    await d.step(2, 'What is left to do');
    await d.point(report);
    await d.pause();
    await d.shot(
      {
        slug: '02-report',
        title: 'The draft and its report',
        description:
          'The report lists the old nodes that need you first, with what to check: here the fields the question asked for and the web search of the research. Below it, the draft in the step editor.'
      },
      { fullPage: true }
    );

    // 3 · Create saves it as a new workflow; the old one stays.
    await d.step(3, 'Create the workflow');
    await d.click(page.getByRole('button', { name: t('admin.ui.saveBar.create'), exact: true }));
    // The id of the new workflow is proposed; another one can be typed.
    const idDialog = page.getByRole('dialog', { name: t('workflows.editor.promptId') });
    await expect(idDialog.getByRole('textbox')).toHaveValue(DRAFT);
    await d.pause();
    await d.shot({
      slug: '03-id',
      title: 'Confirm the id',
      description:
        'Create proposes the id of the new workflow: the old id with "-steps". Keep it, or type another one when that id is taken.'
    });
    await d.click(idDialog.getByRole('button', { name: t('workflows.editor.save') }));
    await expect(page).toHaveURL(new RegExp(`/admin/workflows/${DRAFT}/edit$`), {
      timeout: 15_000
    });
    expect((await page.request.get(`/api/workflows/${SOURCE}`)).ok(), 'the old one stays').toBe(
      true
    );
    await page.goto('/admin/workflows');
    const created = page.getByRole('row').filter({ hasText: DRAFT });
    await expect(created).toBeVisible();
    await d.point(created);
    await d.pause();
    await d.shot({
      slug: '04-created',
      title: 'The new workflow beside the old one',
      description:
        'The new workflow is saved switched off, next to the old one. Switch it on once you checked it, and the old one off.'
    });
  }
});
