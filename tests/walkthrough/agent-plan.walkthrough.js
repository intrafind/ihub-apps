// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An agent that plans its work: the setting "With a plan" with plan approval,
 * and a task whose plan waits for the owner's approval in the chat. The
 * stand-in model writes the plan (`tests/config/e2e-scripts.mjs`, script
 * `agent-plan`). The journey switches `agents` and `agentPlannedMode` on and
 * creates the agent; the cleanup undoes both.
 */

const TEXTS = {
  en: {
    name: 'Ticket digest',
    goal: 'Summarise the support tickets of the week.',
    task: 'Summarise the open tickets of this week'
  },
  de: {
    name: 'Ticket-Übersicht',
    goal: 'Fasse die Support-Tickets der Woche zusammen.',
    task: 'Fasse die offenen Tickets dieser Woche zusammen'
  }
};

const FEATURES = ['agents', 'agentPlannedMode', 'workflows', 'userWorkflows'];
const created = [];
const savedWorkflows = [];
const restore = {};

defineWalkthrough({
  name: 'agent-plan',
  title: 'Let an agent plan its work',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    while (created.length > 0) {
      const removed = await request.delete(`/api/agents/${created.pop()}`);
      if (removed.status() === 401) return;
    }
    while (savedWorkflows.length > 0) {
      const removed = await request.delete(`/api/user-workflows/${savedWorkflows.pop()}`);
      if (removed.status() === 401) return;
    }
    const back = Object.entries(restore).filter(([, on]) => on === false);
    if (back.length > 0) {
      const restored = await request.put('/api/admin/features', {
        data: Object.fromEntries(back)
      });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the features failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    const list = (await features.json()).items || [];
    for (const id of FEATURES) {
      restore[id] = list.find(feature => feature.id === id)?.enabled === true;
    }
    const switched = await page.request.put('/api/admin/features', {
      data: Object.fromEntries(FEATURES.map(id => [id, true]))
    });
    expect(switched.ok()).toBe(true);
    const made = await page.request.post('/api/agents', {
      data: {
        name: text.name,
        goal: text.goal,
        mode: 'planned',
        planApproval: { required: true, coversLaterChanges: true }
      }
    });
    expect(made.status(), await made.text()).toBe(201);
    const agent = await made.json();
    created.push(agent.id);

    // 1 · The setting: with a plan, and each plan waits for approval.
    await d.step(1, 'With a plan');
    await page.goto(`/agents/${agent.id}/edit`);
    const approval = page.getByTestId('agent-plan-approval');
    await expect(approval).toBeVisible();
    await expect(page.getByTestId('agent-plan-approval-warning')).toBeVisible();
    await approval.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(approval);
    await d.pause();
    await d.shot({
      slug: '01-with-a-plan',
      title: 'The agent writes a plan first',
      description:
        'With a plan is selected. Each plan waits for your approval, and the approval also covers changes while it runs. Scheduled runs wait for you each time.'
    });

    // 2 · A task: the agent writes its plan, which waits for approval.
    await d.step(2, 'The plan waits for your approval');
    await page.goto(`/agents/${agent.id}/chats/new`);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.type(input, `${text.task} e2e-script:agent-plan`);
    await d.click(page.getByRole('button', { name: t('chat.send') }).filter({ visible: true }));
    const card = page.getByTestId('checkpoint-card').filter({ visible: true });
    await expect(card.first()).toBeVisible({ timeout: 60_000 });
    await expect(card.first().getByRole('button', { name: /^(Approve|Freigeben)$/ })).toBeVisible();
    await card.first().evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(card.first());
    await d.pause();
    await d.shot({
      slug: '02-plan-approval',
      title: 'The plan waits for your approval',
      description:
        'The plan lists its steps, what done means and an estimate of the cost. Approve runs it; Request changes lets you tell the agent what to change; Cancel stops it.'
    });

    // 3 · The plan card of the answer: each step with its status, and its history.
    await d.step(3, 'Follow the plan');
    const plan = page.getByTestId('plan-card').filter({ visible: true });
    await expect(plan).toHaveCount(1);
    // The steps are named as the agent wrote them.
    await expect(plan.getByTestId('plan-steps')).toContainText('Read the open tickets');
    const history = plan.getByRole('button', { name: t('plan.history.title') });
    await d.click(history);
    await expect(plan.getByTestId('plan-history')).toContainText(t('plan.history.first'));
    await plan.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(plan);
    await d.pause();
    await d.shot({
      slug: '03-plan-card',
      title: 'The plan in the answer',
      description:
        'One card in the answer lists the steps with their status and how many are done. History of the plan shows the first plan and each change the agent makes, with why.'
    });

    // 4 · Approved and finished, the plan can be kept as a workflow of your own.
    await d.step(4, 'Keep the plan as a workflow');
    await d.click(card.first().getByRole('button', { name: /^(Approve|Freigeben)$/ }));
    const save = plan.getByRole('button', { name: t('plan.saveAsWorkflow.button') });
    await expect(save).toBeVisible({ timeout: 90_000 });
    await save.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(save);
    await d.pause();
    await d.shot({
      slug: '04-save-as-workflow',
      title: 'Keep the plan as a workflow',
      description:
        'When the plan has finished, Save as workflow keeps its steps as one of your own workflows, without the approvals.'
    });
    await d.click(save);
    await expect(page).toHaveURL(/\/workflows\/mine\/uwf_/, { timeout: 30_000 });
    savedWorkflows.push(page.url().split('/workflows/mine/')[1].split(/[?#]/)[0]);
    await d.pause();
    await d.shot({
      slug: '05-saved-workflow',
      title: 'The plan as a workflow',
      description:
        "The plan's steps open in the step editor, in their order, with the final check. Run it again whenever you need it."
    });
  }
});
