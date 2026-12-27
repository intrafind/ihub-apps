// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin tests a workflow from its editor: Test opens a panel beside the
 * steps, names the step that reaches a connected system, and starts the steps
 * as they stand. The run asks before the Action step calls its tool (the
 * "draw_flow" tool of the test MCP server), although no approval is set for it.
 * Every step shows what it read and returned, and a step inside a For each
 * shows one item at a time.
 *
 * The Agent step answers from the e2e model stub. The cleanup deletes the
 * workflow and switches the feature off.
 */

const WORKFLOW_ID = 'walkthrough-test-panel';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Review notes', de: 'Prüfnotizen' },
  description: { en: 'Writes a note per topic and draws the review flow.' },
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
      id: 'summary',
      kind: 'agent-step',
      title: { en: 'Summarise the topics', de: 'Themen zusammenfassen' },
      instructions: 'Summarise these topics in one sentence: {{topics}}',
      variables: { topics: { ref: 'input.topics' } }
    },
    {
      id: 'each',
      kind: 'for-each',
      title: { en: 'For each topic', de: 'Für jedes Thema' },
      items: 'input.topics',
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
      id: 'draw',
      kind: 'action',
      title: { en: 'Draw the flow', de: 'Ablauf zeichnen' },
      action: 'e2e-diagrams:draw_flow',
      after: ['each']
    }
  ],
  results: { notes: 'steps.each.output.items' }
};

defineWalkthrough({
  name: 'workflow-test-panel',
  title: 'Test a workflow from its editor and see the values of each step',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await request.put('/api/admin/features', { data: { workflows: false, userWorkflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (
        await request.put('/api/admin/features', { data: { workflows: true, userWorkflows: true } })
      ).ok(),
      'switch on workflows'
    ).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const seeded = await request.post('/api/workflows', { data: WORKFLOW });
    expect(seeded.ok(), `seed: ${await seeded.text()}`).toBe(true);
    const de = look.language === 'de';
    const panel = page.getByTestId('workflow-test-panel');

    // 1 · Test opens beside the steps.
    await page.goto(`/admin/workflows/${WORKFLOW_ID}/edit`);
    await expect(page.getByTestId('step-list')).toBeVisible();
    await d.step(1, 'Select Test');
    await d.click(page.getByTestId('workflow-test-button'));
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('test-steps-asking')).toBeVisible();
    await d.type(
      panel.getByLabel(de ? 'Themen, eins pro Zeile' : 'Topics, one per line'),
      'Rivers\nLakes'
    );
    await d.pause();
    await d.shot({
      slug: '01-start',
      title: 'The test panel',
      description:
        'Test opens a panel beside the steps. It says that a test is a real run, names the steps that reach a connected system, and asks for the inputs of the Start step.'
    });

    // 2 · The run asks before the Action step.
    await d.step(2, 'The test asks before a step changes something');
    await d.click(panel.getByRole('button', { name: t('workflows.test.start') }));
    const notice = page.getByRole('dialog', { name: /AI/ });
    if (await notice.isVisible().catch(() => false)) {
      await notice.getByRole('button').last().click();
    }
    const question = panel.getByTestId('checkpoint-card');
    await expect(question).toBeVisible({ timeout: 30_000 });
    await d.point(question);
    await d.pause();
    await d.shot({
      slug: '02-asks',
      title: 'The test asks first',
      description:
        'In a test the run asks before every Action step that is not known to only read, with what it would send. Nothing was called yet.'
    });
    await d.click(question.getByRole('button', { name: de ? 'Ausführen' : 'Run it', exact: true }));
    await expect(
      panel
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 30_000 });

    // 3 · What each step read and returned.
    await d.step(3, 'See what each step read and returned');
    const summary = panel.getByTestId('step-values-summary');
    await expect(summary).toBeVisible();
    await expect(summary.getByText(/Rivers/).first()).toBeVisible();
    await summary.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(summary);
    await d.pause();
    await d.shot({
      slug: '03-values',
      title: 'Input and output of each step',
      description:
        'Under every step the panel shows the values it read, where each one comes from, and what it returned.'
    });

    // 4 · One item of a For each.
    await d.step(4, 'Go through the items of a For each');
    await d.click(panel.getByRole('button', { name: de ? /^Notiz schreiben/ : /^Write a note/ }));
    const note = panel.getByTestId('step-values-note');
    await expect(note).toBeVisible();
    await d.click(note.getByRole('button', { name: t('workflows.stepValues.nextItem') }));
    await expect(note.getByText(/Lakes/).first()).toBeVisible();
    await note.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '04-item',
      title: 'One item of a For each',
      description: 'A step inside a For each shows its values for one item at a time.'
    });

    // 5 · The editor of a workflow of one's own has the same panel.
    await d.step(5, 'Test a workflow of your own');
    await page.goto('/workflows/mine/new');
    await d.click(page.getByTestId('workflow-test-button'));
    await expect(panel.getByText(t('workflows.test.noInputs'))).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '05-personal',
      title: 'The editor of a personal workflow',
      description: 'People who build their own workflows test them the same way, before they save.'
    });
  }
});
