// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An agent that follows a fixed procedure: the person's own workflow at the
 * version they chose. The journey makes a workflow with two versions and an
 * agent pinned to the first, shows the setting with the newer version on
 * offer, and sends a message that starts the workflow. The workflow writes a
 * report and needs no model. The cleanup removes both and switches the
 * features back.
 */

const TEXTS = {
  en: {
    agent: 'Ticket digest',
    goal: 'Write the weekly ticket digest.',
    workflow: 'Weekly ticket digest',
    task: 'Digest for week 51'
  },
  de: {
    agent: 'Ticket-Übersicht',
    goal: 'Schreibe die wöchentliche Ticket-Übersicht.',
    workflow: 'Wöchentliche Ticket-Übersicht',
    task: 'Übersicht für Woche 51'
  }
};

const definition = (name, template) => ({
  name: { en: name },
  description: { en: 'Writes the digest of the week' },
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
    {
      id: 'report',
      kind: 'write-result',
      name: 'digest.md',
      template,
      variables: { topic: 'input.topic' }
    }
  ],
  results: { report: 'steps.report.output.artifact' }
});

const created = { agents: [], workflows: [] };
const restore = {};

defineWalkthrough({
  name: 'agent-fixed-procedure',
  title: 'Let an agent follow a fixed procedure',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    while (created.agents.length > 0) {
      const removed = await request.delete(`/api/agents/${created.agents.pop()}`);
      if (removed.status() === 401) return;
    }
    while (created.workflows.length > 0) {
      await request.delete(`/api/user-workflows/${created.workflows.pop()}`);
    }
    const back = Object.entries(restore).filter(([, on]) => on === false);
    if (back.length > 0) {
      await request.put('/api/admin/features', { data: Object.fromEntries(back) });
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const features = await request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    const list = (await features.json()).features || [];
    for (const id of ['agents', 'workflows', 'userWorkflows']) {
      restore[id] = list.find(feature => feature.id === id)?.enabled === true;
    }
    const switched = await request.put('/api/admin/features', {
      data: { agents: true, workflows: true, userWorkflows: true }
    });
    expect(switched.ok()).toBe(true);

    const made = await request.post('/api/user-workflows', {
      data: { workflow: definition(text.workflow, '# {{topic}}') }
    });
    expect(made.status(), await made.text()).toBe(201);
    const workflow = await made.json();
    created.workflows.push(workflow.id);
    const changed = await request.put(`/api/user-workflows/${workflow.id}`, {
      data: {
        workflow: definition(text.workflow, '# {{topic}}\n\nWith the open items.'),
        expectedRevision: 1
      }
    });
    expect(changed.ok(), await changed.text()).toBe(true);

    const agentMade = await request.post('/api/agents', {
      data: {
        name: text.agent,
        goal: text.goal,
        mode: 'fixed',
        procedure: { workflowId: workflow.id, revision: 1 }
      }
    });
    expect(agentMade.status(), await agentMade.text()).toBe(201);
    const agent = await agentMade.json();
    created.agents.push(agent.id);

    // 1 · The setting: the workflow at the version chosen, a newer one on offer.
    await d.step(1, 'A fixed procedure');
    await page.goto(`/agents/${agent.id}/edit`);
    const procedure = page.getByTestId('agent-procedure');
    await expect(procedure).toBeVisible();
    await expect(
      procedure.getByText(t('agents.editor.mode.pinned', { revision: 1 }))
    ).toBeVisible();
    await procedure.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(procedure);
    await d.pause();
    await d.shot({
      slug: '01-fixed-procedure',
      title: 'The agent follows one of your workflows',
      description:
        'Fixed procedure is selected. The agent uses version 1 of the workflow; version 2 is newer and can be chosen.'
    });

    // 2 · A message starts the workflow.
    await d.step(2, 'A message starts the workflow');
    await page.goto(`/agents/${agent.id}/chats/new`);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await expect(page.getByTestId('goal-toggle')).toHaveCount(0);
    await d.type(input, text.task);
    await d.click(page.getByRole('button', { name: t('chat.send') }).filter({ visible: true }));
    await expect(page.getByText('digest.md').filter({ visible: true }).first()).toBeVisible({
      timeout: 60_000
    });
    await d.pause();
    await d.shot({
      slug: '02-procedure-ran',
      title: 'The workflow ran',
      description:
        'The message was the input of the workflow. Its result, the digest, is the answer.'
    });
  }
});
