// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A user builds a workflow of their own from steps, shares it with a group
 * and runs it: Start asks for topics, a For each writes a note for each
 * topic, and a Write result collects the notes into one file. The workflow
 * calls no model, so it runs on the e2e server as it is.
 */

const NAME = 'Notes on my topics';

/** Fills a text field of a form; a required field's label ends in " *". */
async function fill(d, form, label, text) {
  if (label instanceof RegExp) return fillField(d, form.getByLabel(label), text);
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const pattern = new RegExp(String.raw`^${escaped}( \*)?$`);
  return fillField(d, form.getByLabel(pattern), text);
}

/** Clears a field and types into it. */
async function fillField(d, field, text) {
  await field.fill('');
  await d.type(field, text);
}

/** Removes the personal workflows this journey made. */
async function removeOwn(request) {
  const list = await request.get('/api/user-workflows?scope=mine');
  if (!list.ok()) return;
  for (const item of (await list.json()).items || []) {
    const name = typeof item.name === 'string' ? item.name : item.name?.en;
    if (name === NAME) await request.delete(`/api/user-workflows/${item.id}`);
  }
}

defineWalkthrough({
  name: 'personal-workflow',
  title: 'Build a workflow of your own, share it and run it',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    await removeOwn(request);
    await request.put('/api/admin/features', {
      data: { workflows: false, userWorkflows: false }
    });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (
        await request.put('/api/admin/features', {
          data: { workflows: true, userWorkflows: true }
        })
      ).ok(),
      'switch on workflows and personal workflows'
    ).toBe(true);
    await removeOwn(request);
    const kind = key => t(`workflows.steps.kinds.${key}`);
    const field = key => t(`workflows.stepEditor.fields.${key}`);
    const addStep = async (button, kindKey) => {
      await d.click(button);
      await d.click(page.getByRole('button', { name: new RegExp(`^${kind(kindKey)}`) }));
    };

    // 1 · The My workflows tab, empty.
    await page.goto('/workflows');
    await d.step(1, 'Open My workflows');
    await d.click(page.getByRole('button', { name: t('workflows.tabs.mine') }));
    await expect(
      page.getByRole('heading', { name: t('workflows.personal.empty.title') })
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-my-workflows',
      title: 'My workflows',
      description:
        'The Workflows page has a tab for your own workflows and the ones others share with you. New workflow starts a list of steps.'
    });

    // 2 · A new workflow: Start asks for topics, a For each writes a note, a
    //     Write result collects the notes.
    await d.step(2, 'Write down the steps');
    await d.click(page.getByRole('link', { name: t('workflows.personal.new') }));
    await expect(page).toHaveURL(/\/workflows\/mine\/new$/);
    const list = page.getByTestId('step-list');
    await expect(list).toBeVisible();
    await fill(d, page, field('workflowName'), NAME);
    await d.click(list.getByRole('button', { name: /Start$/ }));
    const start = page.locator('#step-form-start');
    await d.click(start.getByRole('button', { name: t('workflows.stepEditor.addInput') }));
    await fill(d, start, t('workflows.stepEditor.fields.inputName', { number: 1 }), 'topics');
    await fill(d, start, field('inputLabel'), 'Topics, one per line');
    await start.getByLabel(field('inputType'), { exact: true }).selectOption('lines');

    await addStep(page.getByRole('button', { name: t('workflows.stepEditor.addStep') }), 'forEach');
    const each = page.locator('#step-form-for_each');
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
        title: 'Your steps, in order',
        description:
          'Start asks for topics. For each runs Write a note once per topic, and Collect the notes puts every note into one file. The same step editor admins use, without the admin settings.'
      },
      { fullPage: true }
    );

    // 3 · Create it, then share it with a group for use.
    await d.step(3, 'Create and share it');
    await d.click(page.getByRole('button', { name: t('workflows.personal.editor.create') }));
    await expect(page).toHaveURL(/\/workflows\/mine\/uwf_[0-9a-f]+$/);
    const workflowId = page.url().split('/').pop();
    await d.click(page.getByRole('link', { name: t('workflows.personal.editor.back') }));
    await d.click(page.getByRole('button', { name: t('workflows.tabs.mine') }));
    const card = page.getByTestId('user-workflow-card').filter({ hasText: NAME });
    await expect(card).toBeVisible();
    await d.click(
      card.getByRole('button', { name: t('workflows.personal.actions.more', { name: NAME }) })
    );
    await d.click(page.getByRole('menuitem', { name: t('workflows.personal.actions.share') }));
    const share = page.getByRole('dialog');
    await d.type(share.getByPlaceholder(t('prompts.share.search')), 'users');
    await d.click(share.getByRole('button', { name: /^Users/ }));
    await d.pause();
    await d.shot({
      slug: '03-share',
      title: 'Share it with a group',
      description:
        'Share adds people or groups. Can use lets them run the workflow and copy it; Can edit also lets them change its steps.'
    });
    await d.click(share.getByRole('button', { name: t('common.save') }));
    await expect(share).toBeHidden();
    const saved = await (await request.get(`/api/user-workflows/${workflowId}`)).json();
    expect(saved.shares).toEqual([
      expect.objectContaining({ type: 'group', id: 'users', permission: 'use' })
    ]);

    // 4 · Run it and read the result.
    await d.step(4, 'Run it');
    await d.click(
      card.getByRole('button', { name: t('workflows.personal.actions.runNamed', { name: NAME }) })
    );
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
    await d.pause();
    await d.shot({
      slug: '04-result',
      title: 'The run and its result',
      description:
        'The run went through the three topics, wrote a note for each and collected them into one file. It is listed under My Executions like any other run.'
    });
  }
});
