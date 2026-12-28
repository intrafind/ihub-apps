// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The run view of the new workflow steps: before a run, the start dialog
 * shows what the workflow will do, step by step, with the options of each;
 * during and after the run, its page shows a For each as one progress row
 * that counts its items, however many there are.
 *
 * The five-topic workflow of the For each journey, with a limit of four:
 * the row reads "4 of 4 done" and counts the topic the limit left out. The
 * workflow is saved through the admin API and calls no model. The list of
 * failed items needs a step that fails for some items only, which no step
 * without a model does: `tests/unit/client/workflow-run-view.test.jsx` and
 * `server/tests/workflow-run-view.test.js` cover it.
 */

const WORKFLOW_ID = 'walkthrough-run-view';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Notes on the first four topics', de: 'Notizen zu den ersten vier Themen' },
  description: {
    en: 'Writes a short note for each of the first four topics you list.',
    de: 'Schreibt eine kurze Notiz zu jedem der ersten vier Themen, die Sie auflisten.'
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
      limit: 4,
      parallel: 2,
      onItemError: 'skip',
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
      format: 'markdown',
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

const TOPICS = ['Rivers', 'Mountains', 'Lakes', 'Forests', 'Deserts'];

defineWalkthrough({
  name: 'workflow-run-view',
  title: 'See what a workflow does and follow its run',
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
    const de = look.language === 'de';

    // 1 · The start dialog shows the steps before the run.
    await page.goto('/workflows');
    const title = de ? WORKFLOW.name.de : WORKFLOW.name.en;
    const cardName = title;
    // The card in All workflows: its name is the button that starts it.
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await d.step(1, 'See the steps before you start');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await d.click(dialog.getByText(t('workflows.outline.show'), { exact: true }));
    const outline = dialog.getByTestId('workflow-outline');
    await expect(outline).toBeVisible();
    const each = outline.getByTestId('outline-step-each');
    await expect(each).toContainText(t('workflows.steps.kinds.forEach'));
    await expect(each).toContainText(t('workflows.steps.options.limit'));
    await expect(each).toContainText(t('workflows.steps.values.onItemErrorSkip'));
    await expect(outline.getByTestId('outline-step-note')).toContainText(
      de ? 'Notiz schreiben' : 'Write a note'
    );
    await d.point(outline);
    await d.pause();
    await d.shot({
      slug: '01-outline',
      title: 'The steps, before the run',
      description:
        'Show the steps lists what the workflow will do: it asks for topics, goes through at most four of them, two at a time, and writes a note for each; a topic that fails is noted and the others go on. The step inside the For each sits under it.'
    });

    // 2 · The run: the For each is one progress row.
    await d.type(
      dialog.getByLabel(de ? 'Themen, eins pro Zeile' : 'Topics, one per line'),
      TOPICS.join('\n')
    );
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);
    await expect(
      page
        .locator('header')
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 15_000 });
    const plan = page.getByRole('region', { name: t('workflows.plan.title') });
    // A finished run shows its result first and folds its steps: open them.
    // Watched to its end, the steps stay open; opened later, they are one line.
    const stepsToggle = plan.getByRole('button', { name: t('workflows.plan.title'), exact: true });
    // The steps fold once the result is there: wait for it, so the fold does not close them again.
    await expect(page.getByTestId('run-result')).toBeVisible();
    if ((await stepsToggle.getAttribute('aria-expanded')) === 'false') await d.click(stepsToggle);
    const row = plan.getByTestId('for-each-row-each');
    await expect(row.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '4');
    await expect(row).toContainText(t('workflows.forEachRun.done', { done: 4, total: 4 }));
    await expect(row).toContainText(t('workflows.forEachRun.skipped_one', { count: 1 }));
    const executionId = page.url().split('/').pop();
    const run = await (await request.get(`/api/workflows/executions/${executionId}`)).json();
    expect(run.results.notes, 'one note per topic up to the limit').toEqual([
      '1. Rivers',
      '2. Mountains',
      '3. Lakes',
      '4. Forests'
    ]);
    await d.step(2, 'Follow the run');
    await d.point(row);
    await d.pause();
    await d.shot(
      {
        slug: '02-progress',
        title: 'One row for the whole list',
        description:
          'Under Steps the For each is one progress row: 4 of 4 done, and the fifth topic left out by the limit. Each step names its kind next to its title. A list with 240 documents shows the same single row, and a list of the items that failed when some do.'
      },
      { fullPage: true }
    );
  }
});
