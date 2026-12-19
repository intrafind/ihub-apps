// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A user builds a workflow of their own from steps written in plain words,
 * shares it with a group and runs it: Start asks for topics, For each result
 * asks the assistant for a note on each topic, and Write a report puts the
 * notes together. The editor connects the steps; the user picks no result and
 * writes no template. Then the user starts it from a chat with @. The
 * assistant is the e2e model stub.
 */

const NAME = 'Notes on my topics';
/** The chat app the journey lets offer workflows, and the workflow it lists. */
const CHAT_APP = 'chat';
const LISTED = 'law-consultation-upload';

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

/** Let the chat app offer workflows, or take that back (`on: false`). */
async function offerWorkflows(request, on) {
  const read = await request.get(`/api/admin/apps/${CHAT_APP}`);
  if (!read.ok()) return read;
  const app = await read.json();
  const workflows = (app.workflows || []).filter(id => id !== LISTED);
  const next = { ...app, workflows: on ? [...workflows, LISTED] : workflows };
  if (next.workflows.length === 0) delete next.workflows;
  return request.put(`/api/admin/apps/${CHAT_APP}`, { data: next });
}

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
    await offerWorkflows(request, false);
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
    const kind = key => t(`workflows.simpleSteps.kinds.${key}`);
    const field = key => t(`workflows.stepEditor.fields.${key}`);
    const addStep = async (button, kindKey) => {
      await d.click(button);
      await d.click(page.getByRole('button', { name: new RegExp(`^${kind(kindKey)}`) }));
    };

    // 1 · The My workflows tab, empty.
    await page.goto('/workflows');
    await d.step(1, 'Open My workflows');
    await d.click(page.getByRole('link', { name: t('workflows.tabs.mine') }));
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
    // This journey writes the steps by hand; personal-workflow-from-chat builds them in a conversation.
    await d.click(page.getByRole('button', { name: t('workflows.conversation.skip') }));
    await expect(page.getByTestId('workflow-conversation')).toHaveCount(0);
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
    // The For each goes through the topics by itself: nothing to pick.
    await expect(page.locator('#step-form-for_each')).toContainText(
      t('workflows.simpleSteps.reads.input', { name: 'topics' })
    );
    await addStep(
      page.getByRole('button', {
        name: t('workflows.stepEditor.addInside', { step: kind('forEach') })
      }),
      'assistant'
    );
    const note = page.locator('#step-form-agent_step');
    await fill(d, note, field('title'), 'Write a note');
    await fill(
      d,
      note,
      t('workflows.simpleSteps.fields.task'),
      'Write a short note on this topic.'
    );

    await addStep(page.getByRole('button', { name: t('workflows.stepEditor.addStep') }), 'report');
    const report = page.locator('#step-form-agent_step_2');
    await fill(d, report, field('title'), 'Collect the notes');
    await fill(
      d,
      report,
      t('workflows.simpleSteps.fields.report'),
      'Put the notes together as one list.'
    );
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
          'Each step is one sentence. Start asks for topics, For each result runs Write a note once per topic, and Collect the notes writes the report. No step asks which result to use: each sees the results above it.'
      },
      { fullPage: true }
    );

    await d.click(list.getByRole('button', { name: /Collect the notes$/ }));
    const reads = page.getByTestId('simple-step-reads');
    await expect(reads).toBeVisible();
    // The page scrolls inside its own pane: bring the step's form to the middle of it.
    await reads.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(page.locator('#step-form-agent_step_2'));
    await d.pause();
    await d.shot({
      slug: '03-report-step',
      title: 'A step in plain words',
      description:
        'Write a report asks only what the report should contain. Below it the editor says what the step uses: here the notes of For each result.'
    });
    await d.click(list.getByRole('button', { name: /Collect the notes$/ }));

    // A step described in words: the assistant drafts it, the editor adds it unsaved.
    const describe = page.getByTestId('describe-step');
    await fill(
      d,
      describe,
      t('workflows.describeStep.label'),
      'Then translate the notes into German.'
    );
    await d.click(describe.getByRole('button', { name: t('workflows.describeStep.submit') }));
    await expect(page.getByTestId('drafted-step')).toHaveCount(1);
    await expect(page.getByTestId('describe-step-outcome')).toContainText(
      t('workflows.describeStep.added_one')
    );
    await page
      .getByTestId('drafted-step')
      .evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(page.getByTestId('drafted-step'));
    await d.pause();
    await d.shot({
      slug: '04-described-step',
      title: 'A step from a sentence',
      description:
        'Describe the next step turns a sentence into steps. The new step is marked, and nothing is saved until you create the workflow.'
    });

    // 3 · Create it, then share it with a group for use.
    await d.step(3, 'Create and share it');
    await d.click(page.getByRole('button', { name: t('workflows.personal.editor.create') }));
    await expect(page).toHaveURL(/\/workflows\/mine\/uwf_[0-9a-f]+$/);
    const workflowId = page.url().split('/').pop();
    await d.click(page.getByRole('link', { name: t('workflows.personal.editor.back') }));
    await d.click(page.getByRole('link', { name: t('workflows.tabs.mine') }));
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
      slug: '05-share',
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
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);
    await expect(
      page
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 15_000 });
    const executionId = page.url().split('/').pop();
    const run = await (await request.get(`/api/workflows/executions/${executionId}`)).json();
    // The model stub answers each request with what it was asked.
    expect(run.results.report).toContain('E2E reply to:');
    expect(run.steps.for_each.output.items).toHaveLength(3);
    const result = page.getByTestId('run-result');
    await expect(result.getByRole('heading', { name: 'Report', exact: true })).toBeVisible();
    await d.point(result);
    await d.pause();
    await d.shot({
      slug: '06-result',
      title: 'The run and its result',
      description:
        'The run went through the three topics, asked the assistant for a note on each and wrote the report from the notes. The page opens on the report, ready to copy, download or ask about.'
    });

    // 5 · Start it from a chat: @ lists it under My workflows.
    expect((await offerWorkflows(request, true)).ok(), 'let the chat app offer workflows').toBe(
      true
    );
    await d.step(5, 'Start it from a chat');
    await page.goto(`/apps/${CHAT_APP}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, CHAT_APP);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.type(input, '@Notes');
    const option = page.getByRole('listitem').filter({ hasText: NAME }).first();
    await expect(option).toContainText(t('mentions.myWorkflow'));
    await d.point(option);
    await d.pause();
    await d.shot({
      slug: '07-mention',
      title: 'Your workflow in the chat',
      description:
        'Typing @ in a chat lists your own workflows and those shared with you, under My workflows, next to the workflows of the app.'
    });
    await d.click(option);
    await expect(input).toHaveValue(new RegExp(`^@${workflowId} $`));
    // Typed after the mention: d.type() would clear the field first.
    await input.press('End');
    await input.pressSequentially('Rivers', { delay: 40 });
    await expect(input).toHaveValue(`@${workflowId} Rivers`);
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    await expect(visible(page.getByText(/E2E reply to:/))).toBeVisible({ timeout: 30_000 });
    // The answer came from a run of the personal workflow, not from the model alone.
    await expect
      .poll(
        async () => {
          const runs = await (await request.get('/api/workflows/my-executions?limit=50')).json();
          return (runs.items || []).filter(r => r.workflowId === workflowId).length;
        },
        { message: 'the chat started a run of the personal workflow' }
      )
      .toBeGreaterThan(1);
    await d.pause();
    await d.shot({
      slug: '08-chat-answer',
      title: 'The answer in the chat',
      description:
        'The message after the mention became the topic. The workflow ran as you and its report is the answer in the chat.'
    });
  }
});
