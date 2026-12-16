// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin builds a workflow from steps in the step list, saves it and runs
 * it: Start asks for topics, a For each writes a note for each topic, and a
 * Write result collects the notes into one file. Every field that uses an
 * earlier result is picked from a list; nothing is typed as a reference. The
 * workflow calls no model, so it runs on the e2e server as it is.
 */

const WORKFLOW_ID = 'walkthrough-build-workflow';

/** Fills a text field of the open form of a step. */
async function fill(d, form, label, text) {
  // A required field's label ends in " *": match the label's start.
  const pattern =
    label instanceof RegExp
      ? label
      : new RegExp(String.raw`^${label.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}( \*)?$`);
  const field = form.getByLabel(pattern);
  await field.fill('');
  await d.type(field, text);
}

defineWalkthrough({
  name: 'build-workflow',
  title: 'Build a workflow from steps and run it',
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
    const kind = key => t(`workflows.steps.kinds.${key}`);
    const field = key => t(`workflows.stepEditor.fields.${key}`);
    const addStep = async (button, kindKey) => {
      await d.click(button);
      await d.click(page.getByRole('button', { name: new RegExp(`^${kind(kindKey)}`) }));
    };

    // 1 · A new workflow starts with its Start step.
    await page.goto('/admin/workflows/new/edit');
    const list = page.getByTestId('step-list');
    await expect(list).toBeVisible();
    await d.step(1, 'Start a new workflow');
    await fill(d, page, field('workflowName'), 'Notes on topics');
    await d.click(list.getByRole('button', { name: /Start$/ }));
    const start = page.locator('#step-form-start');
    await d.click(start.getByRole('button', { name: t('workflows.stepEditor.addInput') }));
    await fill(d, start, t('workflows.stepEditor.fields.inputName', { number: 1 }), 'topics');
    await fill(d, start, field('inputLabel'), 'Topics, one per line');
    await start.getByLabel(field('inputType'), { exact: true }).selectOption('lines');
    await d.pause();
    await d.shot({
      slug: '01-start',
      title: 'A new workflow',
      description:
        'A new workflow is a list of steps that runs from top to bottom. It starts with Start, which asks the person running it for a list of topics.'
    });

    // 2 · A For each with a step inside, and a Write result below it.
    await d.step(2, 'Add the steps');
    await addStep(page.getByRole('button', { name: t('workflows.stepEditor.addStep') }), 'forEach');
    const each = page.locator('#step-form-for_each');
    await expect(each).toBeVisible();
    await each
      .getByLabel(new RegExp(`^${field('items')}`))
      .selectOption({ label: t('workflows.steps.ref.input', { name: 'topics' }) });
    await addStep(
      page.getByRole('button', {
        name: t('workflows.stepEditor.addInside', { step: kind('forEach') })
      }),
      'writeResult'
    );
    const note = page.locator('#step-form-write_result');
    await fill(d, note, field('title'), 'Write a note');
    await fill(d, note, new RegExp(`^${field('template')}`), 'Note on {{topic}}');
    await d.click(note.getByRole('button', { name: t('workflows.stepEditor.addVariable') }));
    await fill(d, note, t('workflows.stepEditor.fields.variableName', { number: 1 }), 'topic');
    await note
      .getByLabel(t('workflows.stepEditor.fields.variableValue', { number: 1 }))
      .selectOption('item');

    await addStep(
      page.getByRole('button', { name: t('workflows.stepEditor.addStep') }),
      'writeResult'
    );
    const summary = page.locator('#step-form-write_result_2');
    await fill(d, summary, field('title'), 'Collect the notes');
    await fill(d, summary, new RegExp(`^${field('name')}`), 'notes.md');
    await fill(
      d,
      summary,
      new RegExp(`^${field('template')}`),
      '{{#each notes}}- {{this.artifact.text}}\n{{/each}}'
    );
    await d.click(summary.getByRole('button', { name: t('workflows.stepEditor.addVariable') }));
    await fill(d, summary, t('workflows.stepEditor.fields.variableName', { number: 1 }), 'notes');
    await summary
      .getByLabel(t('workflows.stepEditor.fields.variableValue', { number: 1 }))
      .selectOption('steps.for_each.output.items');
    // Close the forms to see the whole list.
    for (const name of [
      /Start$/,
      new RegExp(`${kind('forEach')}$`),
      /Write a note$/,
      /Collect the notes$/
    ]) {
      await list.getByRole('button', { name }).first().click();
    }
    await expect(page.locator('[id^="step-form-"]')).toHaveCount(0);
    await d.point(list);
    await d.pause();
    await d.shot(
      {
        slug: '02-steps',
        title: 'Three steps, one inside the For each',
        description:
          'The For each goes through the topics and runs Write a note once for each; the note sits indented under it. Collect the notes runs last and gathers every note into one file. Each step can move up or down, be copied or removed.'
      },
      { fullPage: true }
    );

    // 3 · Save: a new workflow asks for its ID.
    await d.step(3, 'Save the workflow');
    await d.click(page.getByRole('button', { name: t('admin.ui.saveBar.create') }));
    const idDialog = page.getByRole('dialog');
    await d.type(idDialog.getByRole('textbox'), WORKFLOW_ID);
    await d.click(idDialog.getByRole('button', { name: t('workflows.editor.save') }));
    await expect(page).toHaveURL(new RegExp(`/admin/workflows/${WORKFLOW_ID}/edit$`));
    const saved = await (await request.get(`/api/workflows/${WORKFLOW_ID}`)).json();
    expect(saved.steps.map(step => [step.id, step.kind, step.parent ?? null])).toEqual([
      ['start', 'start', null],
      ['for_each', 'for-each', null],
      ['write_result', 'write-result', 'for_each'],
      ['write_result_2', 'write-result', null]
    ]);

    // 4 · Run it and read the result.
    await d.step(4, 'Run it and read the result');
    await page.goto('/workflows');
    const card = page
      .getByRole('heading', { name: 'Notes on topics', exact: true })
      .locator('xpath=ancestor::div[contains(@class, "shadow-md")][1]');
    await d.click(card.getByRole('button', { name: t('workflows.start') }));
    const dialog = page.getByRole('dialog');
    await d.type(dialog.getByLabel('Topics, one per line'), 'Rivers\nMountains\nLakes');
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(/\/workflows\/executions\/[^/]+$/);
    await expect(
      page.getByText(t('workflows.statusLabel.completed'), { exact: true }).first()
    ).toBeVisible({ timeout: 15_000 });
    const executionId = page.url().split('/').pop();
    const run = await (await request.get(`/api/workflows/executions/${executionId}`)).json();
    expect(run.results.write_result_2.text).toBe(
      '- Note on Rivers\n- Note on Mountains\n- Note on Lakes\n'
    );
    const output = page.getByText(t('workflows.outputTitle'), { exact: true }).first();
    if (await output.isVisible()) {
      await output.scrollIntoViewIfNeeded();
      await d.point(output);
    }
    await d.pause();
    await d.shot({
      slug: '03-result',
      title: 'The run and its result',
      description:
        'The run went through the three topics and wrote one note each, then Collect the notes wrote one file with every note. The For each shows 3 of 3 done. Download JSON saves what the run returned.'
    });
  }
});
