// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A user builds a workflow of their own in a conversation: they say what it
 * should do, the assistant builds the steps beside the conversation, they
 * change a step by hand, ask for one more thing, and create the workflow.
 * The assistant is the e2e model stub, which builds Find documents, For each
 * result and Write a report from the sentence and adds one step for a
 * follow-up. The saved workflow opens with the conversation again, for changes.
 */

const ASK =
  'Find all documents about our supplier contracts, summarise each one and write me a report of the risks';
const FOLLOW_UP = 'Also list the contract end dates';
const LATER = 'Then name the contact person of each contract';

/** Removes the personal workflows this journey made: their name starts with the ask. */
async function removeOwn(request) {
  const list = await request.get('/api/user-workflows?scope=mine');
  if (!list.ok()) return;
  for (const item of (await list.json()).items || []) {
    const names = typeof item.name === 'string' ? [item.name] : Object.values(item.name || {});
    if (names.some(name => ASK.startsWith(name))) {
      await request.delete(`/api/user-workflows/${item.id}`);
    }
  }
}

defineWalkthrough({
  name: 'personal-workflow-from-chat',
  title: 'Build a workflow of your own in a conversation',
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
          data: { workflows: true, userWorkflows: true, projects: true }
        })
      ).ok(),
      'switch on workflows and personal workflows'
    ).toBe(true);
    await removeOwn(request);
    const conversation = page.getByTestId('workflow-conversation');
    const list = page.getByTestId('step-list');
    const box = conversation.getByRole('textbox');

    // 1 · A new workflow opens with the question.
    await page.goto('/workflows');
    await d.step(1, 'Start a new workflow');
    await d.click(page.getByTestId('new-agent-or-workflow'));
    await d.click(page.getByRole('menuitem', { name: t('workflows.personal.new'), exact: true }));
    await expect(page).toHaveURL(/\/workflows\/mine\/new$/);
    await expect(conversation).toBeVisible();
    await expect(
      conversation.getByText(t('workflows.conversation.question'), { exact: true })
    ).toBeVisible();
    await d.point(conversation);
    await d.pause();
    await d.shot({
      slug: '01-question',
      title: 'What should the workflow do?',
      description:
        'A new workflow opens with a conversation beside the step list. Start with an empty list skips it.'
    });

    // 2 · One sentence becomes three steps.
    await d.step(2, 'Say what it should do');
    await d.type(box, ASK);
    await d.click(conversation.getByRole('button', { name: t('workflows.conversation.send') }));
    await expect(conversation.getByText('I built the steps.', { exact: false })).toBeVisible();
    await expect(page.getByTestId('conversation-step')).toHaveCount(4);
    await expect(list.getByRole('button', { name: /Write the report$/ })).toBeVisible();
    await d.point(list);
    await d.pause();
    await d.shot(
      {
        slug: '02-steps-built',
        title: 'The steps, built from one sentence',
        description:
          'The assistant built Find documents, For each with a summary inside, and Write a report. Each new step is marked. Nothing is saved yet.'
      },
      { fullPage: true }
    );

    // iFinder is not set up here, so the search looks in a project picked at the start.
    await d.click(list.getByRole('button', { name: /Find the documents$/ }));
    const find = page.locator('#step-form-find_documents');
    await expect(find).toContainText(/[“„]Proje[ck]t[”“]/);
    await find.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-search-in-project',
      title: 'The search uses what is set up',
      description:
        'iFinder is not set up on this server, so the assistant built a search in a project. Whoever starts the workflow picks the project.'
    });
    await d.click(list.getByRole('button', { name: /Find the documents$/ }));

    // 3 · A change by hand, then a follow-up that keeps it.
    await d.step(3, 'Change a step and ask for more');
    await d.click(list.getByRole('button', { name: /Summarise it$/ }));
    const summary = page.locator('#step-form-agent_step');
    const title = summary.getByLabel(new RegExp(`^${t('workflows.stepEditor.fields.title')}`));
    await title.fill('');
    await d.type(title, 'Short summary');
    await d.click(list.getByRole('button', { name: /Short summary$/ }));
    await d.type(box, FOLLOW_UP);
    await d.click(conversation.getByRole('button', { name: t('workflows.conversation.send') }));
    await expect(conversation.getByText('I added a step for each document.')).toBeVisible();
    await expect(list.getByRole('button', { name: /Short summary$/ })).toBeVisible();
    const added = page.getByTestId('conversation-step');
    await expect(added).toHaveCount(1);
    await added.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(added);
    await d.pause();
    await d.shot({
      slug: '04-follow-up',
      title: 'A follow-up keeps your own changes',
      description:
        'The summary step was renamed by hand. The follow-up added one step inside For each and kept the new name.'
    });

    // 4 · Create it.
    await d.step(4, 'Create the workflow');
    await d.click(page.getByRole('button', { name: t('workflows.personal.editor.create') }));
    await expect(page).toHaveURL(/\/workflows\/mine\/uwf_[0-9a-f]+$/);
    await expect(
      conversation.getByText(t('workflows.conversation.followUp'), { exact: true })
    ).toBeVisible();
    const workflowId = page.url().split('/').pop();
    const saved = await (await request.get(`/api/user-workflows/${workflowId}`)).json();
    expect(saved.workflow.steps).toHaveLength(6);
    await d.pause();
    await d.shot(
      {
        slug: '05-created',
        title: 'The workflow is saved',
        description:
          'Create workflow saves the steps. The workflow opens with the conversation again, which now asks what should change.'
      },
      { fullPage: true }
    );

    // 5 · Change the saved workflow in the conversation.
    await d.step(5, 'Change the saved workflow in the conversation');
    await d.type(box, LATER);
    await d.click(conversation.getByRole('button', { name: t('workflows.conversation.send') }));
    await expect(conversation.getByText('I added a step for each document.')).toBeVisible();
    await expect(added).toHaveCount(1);
    await added.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(added);
    await d.pause();
    await d.shot({
      slug: '06-changed-later',
      title: 'A saved workflow, changed by a sentence',
      description:
        'The new step is marked and not saved yet. Undo last change takes it back; Save Changes keeps it.'
    });
  }
});
