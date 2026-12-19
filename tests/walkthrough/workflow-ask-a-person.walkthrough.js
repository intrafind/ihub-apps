// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A version 2 workflow asks the person who runs it: a For each goes through
 * a list of rivers, and for the second one an Ask a person step asks whether
 * to keep it. The question appears on the run's page for item 2; the answer
 * continues the run at item 2, and the report lists every river once.
 *
 * The workflow is saved through the admin API (the editor for version 2
 * workflows comes in a later pull request). It calls no model. The cleanup
 * deletes the workflow and switches the feature back off.
 */

const WORKFLOW_ID = 'walkthrough-river-list';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'River list', de: 'Flussliste' },
  description: {
    en: 'Goes through a list of rivers and asks you about the second one.',
    de: 'Geht eine Liste von Flüssen durch und fragt Sie beim zweiten nach.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        rivers: {
          type: 'lines',
          required: true,
          label: { en: 'Rivers', de: 'Flüsse' },
          description: { en: 'One river per line', de: 'Ein Fluss pro Zeile' }
        }
      }
    },
    {
      id: 'each',
      kind: 'for-each',
      title: { en: 'Each river', de: 'Jeder Fluss' },
      items: 'input.rivers',
      collect: 'steps.note.output.artifact.text'
    },
    {
      id: 'second',
      kind: 'branch',
      parent: 'each',
      title: { en: 'The second river?', de: 'Der zweite Fluss?' },
      when: { equals: [{ ref: 'number' }, 2] },
      ifTrue: ['confirm']
    },
    {
      id: 'confirm',
      kind: 'ask-person',
      parent: 'each',
      title: { en: 'Keep the river?', de: 'Fluss behalten?' },
      question: 'Keep "{{river}}" in the list?',
      variables: { river: { ref: 'item' } },
      answer: 'choice',
      options: [
        { value: 'keep', label: { en: 'Keep', de: 'Behalten' } },
        { value: 'mark', label: { en: 'Mark as checked', de: 'Als geprüft markieren' } }
      ]
    },
    {
      id: 'note',
      kind: 'write-result',
      parent: 'each',
      title: { en: 'Note the river', de: 'Fluss notieren' },
      name: 'river.md',
      template: '{{river}}',
      variables: { river: 'item' },
      after: ['second', 'confirm']
    },
    {
      id: 'report',
      kind: 'write-result',
      title: { en: 'Write the list', de: 'Liste schreiben' },
      name: 'rivers.md',
      template: '# Rivers\n\n{{#each rivers}}- {{this}}\n{{/each}}',
      variables: { rivers: 'steps.each.output.items' }
    }
  ],
  results: { list: 'steps.report.output.artifact.text' }
};

const RIVERS = ['Rhine', 'Danube', 'Elbe'];

defineWalkthrough({
  name: 'workflow-ask-a-person',
  title: 'Answer a question of a running workflow',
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

    // 1 · Start the workflow with three rivers.
    await page.goto('/workflows');
    const title = de ? WORKFLOW.name.de : WORKFLOW.name.en;
    const cardName = title;
    // The card in All workflows: its name is the button that starts it.
    const card = page
      .getByTestId('workflows-group-all')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible();
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await d.type(dialog.getByLabel(de ? 'Flüsse' : 'Rivers'), RIVERS.join('\n'));
    await d.step(1, 'Start the workflow with a list');
    await d.pause();
    await d.shot({
      slug: '01-start',
      title: 'Start with a list of rivers',
      description:
        'The start dialog asks for the rivers, one per line. The workflow goes through them one by one.'
    });

    // 2 · The question for item 2 on the run's page.
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);
    // The question card; the question may also be named elsewhere on the page.
    const questionCard = page.getByTestId('checkpoint-card');
    const question = questionCard.getByText('Keep "Danube" in the list?');
    await expect(question).toBeVisible({ timeout: 15_000 });
    // The card says the run needs you, and names the item that asks, in the run's language.
    await expect(
      questionCard.getByRole('heading', { name: t('workflows.checkpoint.needed') })
    ).toBeVisible();
    await expect(questionCard.getByText(/\(\D+ 2 \D+ 3\)$/)).toBeVisible();
    // The header says the run waits, even while the other rivers go on.
    await expect(
      page.getByTestId('run-state-badge').filter({ hasText: t('runState.waiting') })
    ).toBeVisible();
    // Activity is on with workflows: its entry in the sidebar counts the question.
    if (!look.isMobile) {
      await expect(page.getByTestId('sidebar-activity')).toContainText(
        t('activity.badge.needsYou_one', { count: 1 }),
        { timeout: 20_000 }
      );
    }
    await d.step(2, 'The run asks about the second river');
    await d.point(question);
    await d.pause();
    await d.shot({
      slug: '02-question',
      title: 'The question for item 2',
      description:
        'The run stops at the second river: Your answer is needed, and the header says Waiting for an answer while the other rivers go on. The card names the item that asks, and Activity in the sidebar counts the question. A click on a choice answers.'
    });

    // 3 · Answer: the run goes on at item 2 and ends.
    await d.step(3, 'Answer with one click');
    await d.click(questionCard.getByRole('button', { name: /^(Keep|Behalten)$/ }));
    // One click answers; for 5 seconds the answer can still be taken back.
    const held = questionCard.getByTestId('checkpoint-held');
    await expect(held.getByRole('button', { name: t('workflows.checkpoint.undo') })).toBeVisible();
    await expect(page.getByRole('button', { name: t('workflows.checkpoint.submit') })).toHaveCount(
      0
    );
    await d.point(held);
    await d.shot({
      slug: '03-sending',
      title: 'One click answers, with Undo',
      description:
        'A click on Keep answers. For 5 seconds the card shows Sending and Undo, so a wrong click costs nothing; then the answer goes out.'
    });
    await expect(
      page
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 15_000 });
    const plan = page.getByRole('region', { name: t('workflows.plan.title') });
    await expect(plan.getByText(t('workflows.plan.status.completed'), { exact: true })).toHaveCount(
      3
    );
    await expect(page.getByTestId('run-result')).toBeVisible();
    await d.step(4, 'The run finishes the list');
    await d.pause();
    await d.shot(
      {
        slug: '04-done',
        title: 'The run after the answer',
        description:
          'Your answer continues the run at the second river, and the run finishes. The list it wrote comes first; Steps says all three steps are done, and no river was gone through twice.'
      },
      { fullPage: true }
    );
  }
});
