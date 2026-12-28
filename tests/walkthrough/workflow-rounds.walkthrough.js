// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A For each that repeats its one item until a check holds ("Checked task":
 * work, review, again) shows which round runs, "Round 2 of at most 3", and
 * each step of the round with its own status, instead of "0 of 1 done" and
 * every step of the round "running".
 *
 * The rounds here ask the person whether to go again, so the run waits in a
 * round without a model. The workflow is saved through the admin API.
 */

const WORKFLOW_ID = 'walkthrough-rounds';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Draft in rounds', de: 'Entwurf in Runden' },
  description: {
    en: 'Writes a draft and asks you after each round whether to go again.',
    de: 'Schreibt einen Entwurf und fragt Sie nach jeder Runde, ob es weitergehen soll.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        task: { type: 'lines', required: true, label: { en: 'Task', de: 'Aufgabe' } }
      }
    },
    {
      id: 'rounds',
      kind: 'for-each',
      title: { en: 'Until you are happy', de: 'Bis Sie zufrieden sind' },
      items: 'input.task',
      limit: 1,
      repeat: { maxRounds: 3, until: { equals: [{ ref: 'steps.ask.output.answer' }, 'done'] } }
    },
    {
      id: 'draft',
      kind: 'write-result',
      parent: 'rounds',
      title: { en: 'Write the draft', de: 'Entwurf schreiben' },
      name: 'draft.md',
      template: 'Round {{round}}: {{task}}',
      variables: { round: 'round', task: 'item' }
    },
    {
      id: 'ask',
      kind: 'ask-person',
      parent: 'rounds',
      after: ['draft'],
      title: { en: 'Go again?', de: 'Noch eine Runde?' },
      question: 'Go another round on "{{task}}"?',
      variables: { task: { ref: 'item' } },
      answer: 'choice',
      options: [
        { value: 'again', label: { en: 'Again', de: 'Noch einmal' } },
        { value: 'done', label: { en: 'Done', de: 'Fertig' } }
      ]
    }
  ]
};

defineWalkthrough({
  name: 'workflow-rounds',
  title: 'See which round a repeating step is in',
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

    await page.goto('/workflows');
    const cardName = de ? WORKFLOW.name.de : WORKFLOW.name.en;
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible();
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    await d.type(dialog.getByLabel(de ? 'Aufgabe' : 'Task'), 'A note on the Rhine');
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);

    // Round 1 asks; one more round.
    const plan = page.getByRole('region', { name: t('workflows.plan.title') });
    const row = plan.getByTestId('for-each-row-rounds');
    const roundText = round => t('workflows.forEachRun.round', { round, maxRounds: 3 });
    await expect(row).toContainText(roundText(1), { timeout: 15_000 });
    const questionCard = page.getByTestId('checkpoint-card');
    await expect(
      questionCard.getByText('Go another round on "A note on the Rhine"?')
    ).toBeVisible();
    // A new question takes no click in its first moment (a guard against stray clicks).
    await page.waitForTimeout(1500);
    await d.click(questionCard.getByRole('button', { name: de ? 'Noch einmal' : 'Again' }));
    // One click answers after 5 seconds, in which Undo can take it back.
    await expect(questionCard.getByTestId('checkpoint-held')).toBeVisible();

    // Round 2 asks again: the row says the round.
    await expect(row).toContainText(roundText(2), { timeout: 30_000 });
    await expect(questionCard.getByRole('button', { name: de ? 'Fertig' : 'Done' })).toBeVisible();
    await d.step(1, 'See the round');
    await d.point(row);
    await d.pause();
    await d.shot(
      {
        slug: '01-round',
        title: 'Round 2 of at most 3',
        description:
          'A step that repeats one task until it holds says which round runs and that it waits, instead of 0 of 1 done. A step of the round that has not run yet in this round no longer shows as running.'
      },
      { fullPage: true }
    );

    await page.waitForTimeout(1500);
    await d.click(questionCard.getByRole('button', { name: de ? 'Fertig' : 'Done' }));
    await expect(
      page
        .locator('header')
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 20_000 });
  }
});
