// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The two "Claude-style Autonomous Agent" workflows, rebuilt on the new
 * steps, ship as the checked task and the planned research: the Workflows
 * page lists both, and the checked task's start dialog takes the task that
 * the legacy workflow read from an agent inbox.
 *
 * The journey stops before the run: the review needs a model that answers in
 * the shape of a verdict, which the stand-in model of the walkthroughs does
 * not. `server/tests/workflow-rebuilt-agents.test.js` runs both to their
 * results.
 */

const NAME = {
  en: 'Checked task: do a task, then have it reviewed until it holds',
  de: 'Geprüfte Aufgabe: Aufgabe erledigen und prüfen lassen, bis sie standhält'
};

const PLANNED = {
  en: 'Planned research: split a task, research each part, review the report',
  de: 'Geplante Recherche: Aufgabe aufteilen, jeden Teil recherchieren, Bericht prüfen'
};

const TASK = {
  en: 'Compare the heat pump subsidies of Germany and Austria in 2026',
  de: 'Vergleiche die Wärmepumpen-Förderung in Deutschland und Österreich 2026'
};

defineWalkthrough({
  name: 'checked-task',
  title: 'Have a task done and reviewed by the rebuilt agent workflows',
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

    // 1 · The Workflows page lists both rebuilt workflows.
    await page.goto('/workflows');
    const de = look.language === 'de';
    const cardName = de ? NAME.de : NAME.en;
    const cardOf = name =>
      page
        .getByTestId('workflows-group-all')
        .getByTestId('workflow-card')
        .filter({ has: page.getByRole('button', { name, exact: true }) });
    const card = cardOf(cardName);
    await expect(card).toBeVisible();
    await expect(cardOf(de ? PLANNED.de : PLANNED.en)).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await expect(card).toContainText(t('workflows.card.needs', { inputs: '' }).trim());
    await d.step(1, 'Find the checked task on the Workflows page');
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-workflow-card',
      title: 'The checked task',
      description:
        'Workflows lists the checked task and the planned research, built from steps, next to the two legacy agent workflows they rebuild.'
    });

    // 2 · The start dialog takes the research task.
    await d.step(2, 'Name the task');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await d.type(dialog.getByRole('textbox').first(), TASK[look.language] ?? TASK.en);
    await d.pause();
    await d.shot({
      slug: '02-start-dialog',
      title: 'The task',
      description:
        'The workflow does the task with web search; a reviewer tries to break the result, and the draft is revised until it holds, at most six times.'
    });
  }
});
