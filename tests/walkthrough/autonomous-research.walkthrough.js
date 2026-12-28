// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Research that runs on its own, rebuilt on the new steps, ships as a
 * workflow of its own next to "Iterative Research (Autonomous)": the
 * Workflows page lists it, and its start dialog takes the research task.
 *
 * The journey stops before the run: its rounds need a model that answers in
 * the shape of findings, which the stand-in model of the walkthroughs does
 * not. `server/tests/workflow-rebuilt-research.test.js` runs it, the research
 * assistant and the topic deep dive to their reports.
 */

const NAME = {
  en: 'Autonomous research: research until the picture is complete',
  de: 'Autonome Recherche: recherchieren, bis das Bild vollständig ist'
};

const TASK = {
  en: 'Ada Lovelace: her work, her collaborators and her legacy',
  de: 'Ada Lovelace: ihr Werk, ihre Zusammenarbeit und ihr Vermächtnis'
};

defineWalkthrough({
  name: 'autonomous-research',
  title: 'Let the rebuilt autonomous research run on a task',
  looks: ['de'],
  cleanup: async ({ request }) => {
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    expect(
      (await page.request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);

    // 1 · The Workflows page lists the rebuilt workflow.
    await page.goto('/workflows');
    const de = look.language === 'de';
    const cardName = de ? NAME.de : NAME.en;
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await expect(card).toContainText(t('workflows.card.needs', { inputs: '' }).trim());
    await d.step(1, 'Find the autonomous research on the Workflows page');
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-workflow-card',
      title: 'The rebuilt autonomous research',
      description:
        'Workflows lists the autonomous research built from steps, next to the legacy workflows it rebuilds.'
    });

    // 2 · The start dialog takes the research task.
    await d.step(2, 'Name the research task');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await d.type(dialog.getByRole('textbox').first(), TASK[look.language] ?? TASK.en);
    await d.pause();
    await d.shot({
      slug: '02-start-dialog',
      title: 'The research task',
      description:
        'The workflow researches the task on the web in three to five rounds, one missing aspect per round, and writes a report with numbered sources.'
    });
  }
});
