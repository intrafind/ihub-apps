// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Research with a person in the loop, rebuilt on the new steps, ships as a
 * workflow of its own next to "Iterative Research (Human Review)": the
 * Workflows page lists it, and its start dialog takes the research task.
 *
 * The journey stops before the run: its steps need a model that answers in
 * the shape of a plan and of findings, which the stand-in model of the
 * walkthroughs does not. `server/tests/workflow-iterative-research.test.js`
 * runs it through the questions to its report.
 */

const NAME = {
  en: 'Research with review: one topic at a time',
  de: 'Recherche mit Prüfung: ein Thema nach dem anderen'
};

const TASK = {
  en: 'What do European cities do against heat in summer?',
  de: 'Was tun europäische Städte gegen Hitze im Sommer?'
};

defineWalkthrough({
  name: 'iterative-research-rebuilt',
  title: 'Research a task topic by topic with the rebuilt workflow',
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
      .getByTestId('workflows-group-all')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await expect(card).toContainText(t('workflows.card.needs', { inputs: '' }).trim());
    await d.step(1, 'Find the research with review on the Workflows page');
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-workflow-card',
      title: 'The rebuilt research with review',
      description:
        'Workflows lists the research with review built from steps, next to the legacy workflow it rebuilds.'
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
        'The workflow plans the topics of the task, researches each on the web and asks you after each round whether to include it or research further.'
    });
  }
});
