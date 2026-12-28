// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A version 2 workflow with a For each (#3788): the start dialog takes a
 * list, one line per item; the run goes through the list and writes a note
 * per line; the run's page lists the For each with the step inside it, and
 * the result holds one note per line, in the order of the list.
 *
 * The workflow is saved through the admin API: the editor for version 2
 * workflows comes in a later pull request. It calls no model, so the journey
 * needs none. The cleanup deletes the workflow and switches the feature back
 * off.
 */

const WORKFLOW_ID = 'walkthrough-notes-per-line';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'A note per topic', de: 'Eine Notiz pro Thema' },
  description: {
    en: 'Writes a short note for every topic you list.',
    de: 'Schreibt eine kurze Notiz zu jedem Thema, das Sie auflisten.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        topics: {
          type: 'lines',
          required: true,
          label: { en: 'Topics, one per line', de: 'Themen, eins pro Zeile' }
        }
      }
    },
    {
      id: 'each',
      kind: 'for-each',
      title: { en: 'For each topic', de: 'Für jedes Thema' },
      items: 'input.topics',
      parallel: 2,
      collect: 'steps.note.output.artifact.text'
    },
    {
      id: 'note',
      kind: 'write-result',
      parent: 'each',
      title: { en: 'Write a note', de: 'Notiz schreiben' },
      name: 'note.md',
      template: '{{number}}. {{topic}}',
      variables: { number: 'number', topic: 'item' }
    },
    {
      id: 'summary',
      kind: 'write-result',
      title: { en: 'Write the summary', de: 'Zusammenfassung schreiben' },
      name: 'summary.md',
      template: '{{done}} of {{total}} topics done',
      variables: {
        done: 'steps.each.output.count.processed',
        total: 'steps.each.output.count.total'
      }
    }
  ],
  results: {
    notes: 'steps.each.output.items',
    summary: 'steps.summary.output.artifact.text'
  }
};

const TOPICS = ['Rivers', 'Mountains', 'Lakes'];

defineWalkthrough({
  name: 'workflow-for-each',
  title: 'A workflow that goes through a list',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (await request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    expect((await request.post('/api/workflows', { data: WORKFLOW })).status(), 'save').toBe(201);

    // 1 · The start dialog takes the list, one topic per line.
    await page.goto('/workflows');
    const de = look.language === 'de';
    const title = de ? WORKFLOW.name.de : WORKFLOW.name.en;
    const cardName = title;
    // The card in All workflows: its name is the button that starts it.
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await d.step(1, 'Start the workflow with a list');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await d.type(
      dialog.getByLabel(de ? 'Themen, eins pro Zeile' : 'Topics, one per line'),
      TOPICS.join('\n')
    );
    await d.pause();
    await d.shot({
      slug: '01-list',
      title: 'A list, one topic per line',
      description:
        'The workflow asks for a list. Each line is one topic, and the workflow will go through them one by one.'
    });

    // 2 · The run's page: the For each with its step, and one note per topic.
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);
    await expect(
      page
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 15_000 });
    const plan = page.getByRole('region', { name: t('workflows.plan.title') });
    await expect(plan).toBeVisible();
    // A finished run shows its result first and folds its steps: open them.
    // Watched to its end, the steps stay open; opened later, they are one line.
    const stepsToggle = plan.getByRole('button', { name: t('workflows.plan.title'), exact: true });
    // The steps fold once the result is there: wait for it, so the fold does not close them again.
    await expect(page.getByTestId('run-result')).toBeVisible();
    if ((await stepsToggle.getAttribute('aria-expanded')) === 'false') await d.click(stepsToggle);
    await expect(plan.getByText(de ? 'Für jedes Thema' : 'For each topic')).toBeVisible();
    await expect(plan.getByText(de ? 'Notiz schreiben' : 'Write a note')).toBeVisible();
    const executionId = page.url().split('/').pop();
    const run = await (await request.get(`/api/workflows/executions/${executionId}`)).json();
    expect(run.results.notes, 'one note per topic, in the order of the list').toEqual([
      '1. Rivers',
      '2. Mountains',
      '3. Lakes'
    ]);
    expect(run.results.summary).toBe('3 of 3 topics done');
    await d.step(2, 'The run goes through the list');
    await d.point(plan);
    await d.pause();
    await d.shot(
      {
        slug: '02-run',
        title: 'One note per topic',
        description:
          'Under Steps the For each shows the step it runs for every topic: three topics, three notes, in the order of the list. The result above the steps holds the summary and the three notes.'
      },
      { fullPage: true }
    );
  }
});
