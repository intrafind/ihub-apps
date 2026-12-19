// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A workflow started from a chat reads the chat: a personal workflow of one
 * Ask the assistant step, "Summarise this conversation", gets the turns above
 * the mention as data. The assistant is the e2e model stub, which repeats
 * what it was given, so the answer shows the conversation the step read.
 * In the step editor, "Use result of step…" offers the chat's parts too.
 */

const NAME = 'Summarise this conversation';
const QUESTION = 'What do rivers carry to the sea?';
/** The chat app the journey lets offer workflows, and the workflow it lists. */
const CHAT_APP = 'chat';
const LISTED = 'law-consultation-upload';

const WORKFLOW = {
  name: { en: NAME },
  description: { en: 'Sums up the chat it is started from.' },
  steps: [
    { id: 'start', kind: 'start' },
    {
      id: 'summary',
      kind: 'agent-step',
      title: { en: 'Summarise the conversation' },
      instructions: 'Summarise this conversation in three sentences.'
    }
  ],
  results: { summary: 'steps.summary.output.text' }
};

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
  name: 'workflow-chat-context',
  title: 'A workflow started from a chat reads the chat',
  looks: ['de'],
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
    expect((await offerWorkflows(request, true)).ok(), 'let the chat app offer workflows').toBe(
      true
    );
    await removeOwn(request);
    const created = await request.post('/api/user-workflows', { data: { workflow: WORKFLOW } });
    expect(created.status(), `create: ${await created.text()}`).toBe(201);
    const workflowId = (await created.json()).id;

    // 1 · An ordinary question first: this is the conversation to sum up.
    await d.step(1, 'Ask something in a chat');
    await page.goto(`/apps/${CHAT_APP}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, CHAT_APP);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    const send = visible(page.getByRole('button', { name: t('common.send'), exact: true }));
    await d.type(input, QUESTION);
    await d.click(send);
    await expect(visible(page.getByText(`E2E reply to: ${QUESTION}`))).toBeVisible({
      timeout: 30_000
    });

    // 2 · @ lists the workflow; the mention alone starts it.
    await d.step(2, 'Start the workflow with @');
    await d.type(input, '@Summ');
    const option = page.getByRole('listitem').filter({ hasText: NAME }).first();
    await expect(option).toContainText(t('mentions.myWorkflow'));
    await d.point(option);
    await d.pause();
    await d.shot({
      slug: '01-mention',
      title: 'Start it below the conversation',
      description:
        'After a question and its answer, typing @ lists the workflow "Summarise this conversation". It has one step: ask the assistant to sum up the conversation.'
    });
    await d.click(option);
    await expect(input).toHaveValue(`@${workflowId} `);
    await d.click(send);

    // 3 · The step read the turns above the mention.
    await d.step(3, 'Read the summary');
    await expect(visible(page.getByText(/conversation/).filter({ hasText: QUESTION }))).toBeVisible(
      { timeout: 30_000 }
    );
    await expect(visible(page.getByText(NAME))).toBeVisible();
    // The message shows the workflow by its name, not by its id.
    await expect(visible(page.getByText(`@${NAME}`, { exact: true }))).toBeVisible();
    await expect(page.getByText(`@${workflowId}`)).toHaveCount(0);
    await d.pause();
    await d.shot({
      slug: '02-summary',
      title: 'The step read the chat',
      description:
        'Your message shows the workflow by its name. The answer comes from the workflow: its step got the question and the answer above the mention as data, without any setting. The test model repeats what it got, so you see the conversation it read.'
    });

    // 4 · In the step editor, a step can name a part of the chat itself.
    await d.step(4, 'Pick a part of the chat in the step editor');
    await page.goto('/admin/workflows/new/edit');
    const list = page.getByTestId('step-list');
    await expect(list).toBeVisible();
    await d.click(page.getByRole('button', { name: t('workflows.stepEditor.addStep') }));
    await d.click(
      page.getByRole('button', { name: new RegExp(`^${t('workflows.steps.kinds.writeResult')}`) })
    );
    const form = page.locator('#step-form-write_result');
    await expect(form).toBeVisible();
    await d.click(form.getByRole('button', { name: t('workflows.stepEditor.addVariable') }));
    const name = form.getByLabel(t('workflows.stepEditor.fields.variableName', { number: 1 }));
    await d.type(name, 'conversation');
    const value = form.getByLabel(t('workflows.stepEditor.fields.variableValue', { number: 1 }));
    const chatGroup = value.locator('optgroup', {
      has: page.locator('option[value="chat.messages"]')
    });
    await expect(chatGroup).toHaveAttribute('label', t('workflows.stepEditor.picker.chat'));
    await value.selectOption('chat.messages');
    await expect(value.locator('option:checked')).toHaveText(
      t('workflows.steps.ref.chatPart', { part: t('workflows.steps.ref.chat.messages') })
    );
    await d.point(value);
    await d.pause();
    await d.shot({
      slug: '03-pick-chat',
      title: 'Name a part of the chat',
      description:
        'In the step editor, "Use result of step…" has a group "The chat it starts from": its messages, its sources and its files. A step that names one gets only what it names.'
    });
  }
});
