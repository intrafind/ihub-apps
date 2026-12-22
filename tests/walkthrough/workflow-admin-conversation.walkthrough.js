// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin changes an existing workflow in a conversation beside the step
 * list: they open it, say what to add, and the new step appears, marked and
 * unsaved, while the step connected by hand keeps its connections. The
 * assistant is the e2e model stub, which adds one step for a follow-up.
 */

const WORKFLOW_ID = 'walkthrough-admin-conversation';
const ASK = 'Then list the open questions of the summary';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Topic summary', de: 'Zusammenfassung zu einem Thema' },
  description: { en: 'Summarises a topic and writes a file.' },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { topic: { type: 'text' }, audience: { type: 'text' } }
    },
    {
      id: 'summary',
      kind: 'agent-step',
      title: 'Summarise the topic',
      instructions: 'Summarise the topic in five sentences.',
      variables: { subject: { ref: 'input.topic' } }
    },
    {
      id: 'file',
      kind: 'write-result',
      title: 'Write the file',
      name: 'summary.md',
      format: 'markdown',
      template: '{{text}}',
      variables: { text: 'steps.summary.output.text' }
    }
  ],
  results: { file: 'steps.file.output.artifact' }
};

defineWalkthrough({
  name: 'workflow-admin-conversation',
  title: 'Change a workflow in a conversation, as an admin',
  looks: ['de', 'phone', 'dark'],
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
    const conversation = page.getByTestId('workflow-conversation');

    // 1 · The conversation opens beside the step list.
    await page.goto(`/admin/workflows/${WORKFLOW_ID}/edit`);
    await d.step(1, 'Open the conversation');
    await expect(page.getByTestId('step-list')).toBeVisible();
    await d.click(page.getByRole('button', { name: t('workflows.conversation.open') }));
    await expect(conversation).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-conversation',
      title: 'The conversation in the admin editor',
      description: 'A button beside List and Flow opens the conversation next to the step list.'
    });

    // 2 · One sentence adds a step.
    await d.step(2, 'Say what should change');
    await d.type(conversation.getByRole('textbox'), ASK);
    await d.click(conversation.getByRole('button', { name: t('workflows.conversation.send') }));
    await expect(conversation.getByText('I added a step.')).toBeVisible();
    const added = page.getByTestId('conversation-step');
    await expect(added).toHaveCount(1);
    await added.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(added);
    await d.pause();
    await d.shot({
      slug: '02-step-added',
      title: 'The step is added, not saved',
      description:
        'The new step is marked in the list. The steps connected by hand keep their connections.'
    });

    // 3 · Save it.
    await d.step(3, 'Save the workflow');
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect
      .poll(async () => {
        const saved = await (await request.get(`/api/workflows/${WORKFLOW_ID}`)).json();
        return saved.steps.length;
      })
      .toBe(4);
    const saved = await (await request.get(`/api/workflows/${WORKFLOW_ID}`)).json();
    expect(saved.steps.find(step => step.id === 'summary').variables).toEqual({
      subject: { ref: 'input.topic' }
    });
  }
});
