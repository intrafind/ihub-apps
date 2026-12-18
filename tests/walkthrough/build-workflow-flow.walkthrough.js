// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin opens a workflow made of steps in the flow view: the same steps as
 * the list, drawn as boxes and arrows, with the For each as a frame around the
 * step it repeats. Selecting a step opens its form and the steps it runs
 * after; the admin adds a step and makes it run after another one; the list
 * shows the new order. The workflow calls no model.
 */

const WORKFLOW_ID = 'walkthrough-flow-editor';

/** Notes on topics: Start, a For each writing a note per topic, and a summary. */
const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Notes on topics', de: 'Notizen zu Themen' },
  description: { en: 'One note per topic, then all notes in one file.' },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { topics: { type: 'lines', label: { en: 'Topics, one per line' } } }
    },
    { id: 'for_each', kind: 'for-each', items: 'input.topics', onItemError: 'skip' },
    {
      id: 'write_result',
      kind: 'write-result',
      parent: 'for_each',
      title: 'Write a note',
      name: 'result.md',
      format: 'markdown',
      template: 'Note on {{topic}}',
      variables: { topic: 'item' }
    },
    {
      id: 'write_result_2',
      kind: 'write-result',
      title: 'Collect the notes',
      name: 'notes.md',
      format: 'markdown',
      template: '{{#each notes}}- {{this.artifact.text}}\n{{/each}}',
      variables: { notes: 'steps.for_each.output.items' }
    }
  ],
  results: { write_result_2: 'steps.write_result_2.output.artifact' }
};

defineWalkthrough({
  name: 'build-workflow-flow',
  title: 'Arrange a workflow in the flow view',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (await request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const seeded = await request.post('/api/workflows', { data: WORKFLOW });
    expect(seeded.ok(), `seed: ${await seeded.text()}`).toBe(true);
    const kind = key => t(`workflows.steps.kinds.${key}`);

    // 1 · The same steps, drawn as a flow.
    await page.goto(`/admin/workflows/${WORKFLOW_ID}/edit`);
    await expect(page.getByTestId('step-list')).toBeVisible();
    await d.step(1, 'Open the flow view');
    await d.click(
      page.getByRole('button', { name: t('workflows.flowEditor.viewFlow'), exact: true })
    );
    const canvas = page.getByTestId('flow-editor');
    await expect(canvas.locator('.react-flow__node')).toHaveCount(4);
    await d.pause();
    await d.shot({
      slug: '01-flow',
      title: 'The steps as a flow',
      description:
        'List and Flow show the same workflow. Each box is a step and an arrow means the lower step runs after the upper one; a dashed arrow means it uses that result. The For each is a frame around the step it repeats for each topic.'
    });

    // 2 · Add a step and say what it runs after.
    await d.step(2, 'Add a step and connect it');
    await d.click(page.getByRole('button', { name: t('workflows.stepEditor.addStep') }));
    await d.click(page.getByRole('button', { name: new RegExp(`^${kind('askPerson')}`) }));
    const panel = page.getByTestId('flow-panel');
    await expect(panel).toBeVisible();
    const question = panel.getByLabel(new RegExp(`^${t('workflows.stepEditor.fields.question')}`));
    await question.fill('');
    await d.type(question, 'Are the notes complete?');
    const runsAfter = panel.getByTestId('flow-runs-after');
    // Added last, it runs after Collect the notes; it should ask before that step instead.
    await d.click(runsAfter.getByRole('checkbox', { name: 'Collect the notes' }));
    await d.click(runsAfter.getByRole('checkbox', { name: kind('forEach') }));
    const ask = canvas.locator(`.react-flow__node[aria-label="${kind('askPerson')}"]`);
    await d.click(canvas.locator('.react-flow__node[aria-label="Collect the notes"]'));
    await d.click(
      page.getByTestId('flow-runs-after').getByRole('checkbox', { name: kind('askPerson') })
    );
    await expect(ask).toBeVisible();
    await d.point(page.getByTestId('flow-runs-after'));
    await d.pause();
    await d.shot(
      {
        slug: '02-runs-after',
        title: 'A new step and what it runs after',
        description:
          'Ask a person now runs after the For each, and Collect the notes runs after Ask a person. Runs after lists the steps a step can wait for; a step whose result it uses stays ticked and is changed in the form.'
      },
      { fullPage: true }
    );

    // 3 · The list shows the new order.
    await d.step(3, 'Back in the list');
    await d.click(
      page.getByRole('button', { name: t('workflows.flowEditor.viewList'), exact: true })
    );
    const list = page.getByTestId('step-list');
    await expect(
      list.getByRole('button', {
        name: new RegExp(`^${t('workflows.stepEditor.stepNumber', { number: 3 })}`)
      })
    ).toContainText(kind('askPerson'));
    await d.point(list);
    await d.pause();
    await d.shot({
      slug: '03-list',
      title: 'The list follows the flow',
      description:
        'The list shows the steps in the order they run: Ask a person comes before Collect the notes. Save keeps the workflow and where each box stands.'
    });
  }
});
