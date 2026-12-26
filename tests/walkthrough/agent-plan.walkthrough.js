// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An agent that plans its work: the setting "With a plan" with plan approval,
 * and a task whose plan waits for the owner's approval in the chat. The person
 * sends it back once, changes the second plan in place and approves it; only
 * then does the workflow run start. The stand-in model writes the plan (`tests/config/e2e-scripts.mjs`, script
 * `agent-plan`). The journey switches `agents` and `agentPlannedMode` on and
 * creates the agent; the cleanup undoes both.
 */

const TEXTS = {
  en: {
    name: 'Ticket digest',
    goal: 'Summarise the support tickets of the week.',
    task: 'Summarise the open tickets of this week',
    changes: 'Mark the tickets that wait for us in a step of its own',
    edited: 'Write a one-page summary by customer',
    step: 'Name the customers to call first',
    instructions: 'Pick the three customers who have waited longest and say why.'
  },
  de: {
    name: 'Ticket-Übersicht',
    goal: 'Fasse die Support-Tickets der Woche zusammen.',
    task: 'Fasse die offenen Tickets dieser Woche zusammen',
    changes: 'Markiere die Tickets, die auf uns warten, in einem eigenen Schritt',
    edited: 'Eine Seite je Kunde zusammenfassen',
    step: 'Kunden nennen, die wir zuerst anrufen',
    instructions: 'Wähle die drei Kunden, die am längsten warten, und sag warum.'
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
    const cards = page.getByTestId('plan-approval-card').filter({ visible: true });
    await expect(cards).toHaveCount(1, { timeout: 60_000 });
    await expect(cards.getByTestId('plan-approve')).toBeVisible();
    await cards.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(cards);
    await d.pause();
    await d.shot({
      slug: '02-plan-approval',
      title: 'The plan waits for your approval',
      description:
        'The plan lists its steps, what done means and an estimate of the cost. Nothing runs yet: approve it, edit it, ask the agent for changes, or cancel it.'
    });

    // 3 · Request changes: the agent goes on in the same chat and writes a new plan.
    await d.step(3, 'Ask the agent for changes');
    await d.click(cards.getByTestId('plan-request-changes'));
    const request = cards.getByTestId('plan-change-request');
    await d.type(request.getByRole('textbox'), text.changes);
    await d.pause();
    await d.shot({
      slug: '03-request-changes',
      title: 'Say what to change',
      description: 'Request changes opens a text field. Your text goes back to the agent.'
    });
    await d.click(request.getByRole('button', { name: t('plan.approval.sendChanges') }));
    await expect(cards).toHaveCount(2, { timeout: 60_000 });
    const card = cards.last();
    await expect(card.getByTestId('plan-approve')).toBeVisible({ timeout: 60_000 });
    await expect(card.getByTestId('plan-approval-steps').getByRole('listitem')).toHaveCount(3);
    await card.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '04-new-plan',
      title: 'The agent writes a new plan',
      description:
        'The agent changed the plan as you asked, in the same chat. The first plan is folded above it.'
    });

    // The plan still waits when the chat is opened again: only that card comes back.
    await page.reload();
    await expect(cards).toHaveCount(1, { timeout: 30_000 });
    await expect(card.getByTestId('plan-approve')).toBeVisible();

    // 4 · Edit the plan in place, then approve it with the changes.
    await d.step(4, 'Change the plan yourself');
    await d.click(card.getByTestId('plan-edit'));
    const last = card.getByLabel(t('plan.approval.stepTitle').replace('{{number}}', '3'));
    await last.fill(text.edited);
    await d.click(card.getByTestId('plan-add-step'));
    await page.keyboard.type(text.step);
    await card
      .getByLabel(t('plan.approval.stepInstructions').replace('{{number}}', '3'))
      .fill(text.instructions);
    await card.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '05-edit-plan',
      title: 'Change the plan in place',
      description:
        'Edit plan turns the steps into fields: change titles and instructions, move, add or remove steps, and change what done means.'
    });
    await d.click(card.getByTestId('plan-approve'));

    // 5 · The plan card of the answer: each step with its status, and its history.
    await d.step(5, 'Follow the plan');
    const plan = page.getByTestId('plan-card').filter({ visible: true });
    await expect(plan).toHaveCount(1);
    // The steps are named as the agent wrote them.
    await expect(plan.getByTestId('plan-steps')).toContainText('Read the open tickets');
    // The run follows the person's version.
    await expect(plan.getByTestId('plan-steps')).toContainText(text.edited);
    await expect(plan.getByTestId('plan-steps')).toContainText(text.step);
    const history = plan.getByRole('button', { name: t('plan.history.title') });
    await d.click(history);
    await expect(plan.getByTestId('plan-history')).toContainText(t('plan.history.first'));
    await plan.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(plan);
    await d.pause();
    await d.shot({
      slug: '06-plan-card',
      title: 'The plan in the answer',
      description:
        'One card in the answer lists the steps with their status and how many are done. History of the plan shows the first plan and each change the agent makes, with why.'
    });

    // 6 · Finished, the plan can be kept as a workflow of your own.
    await d.step(6, 'Keep the plan as a workflow');
    const save = plan.getByRole('button', { name: t('plan.saveAsWorkflow.button') });
    await expect(save).toBeVisible({ timeout: 90_000 });
    await save.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(save);
    await d.pause();
    await d.shot({
      slug: '07-save-as-workflow',
      title: 'Keep the plan as a workflow',
      description:
        'When the plan has finished, Save as workflow keeps its steps as one of your own workflows, without the approvals.'
    });
    await d.click(save);
    await expect(page).toHaveURL(/\/workflows\/mine\/uwf_/, { timeout: 30_000 });
    savedWorkflows.push(page.url().split('/workflows/mine/')[1].split(/[?#]/)[0]);
    await d.pause();
    await d.shot({
      slug: '08-saved-workflow',
      title: 'The plan as a workflow',
      description:
        "The plan's steps open in the step editor, in their order, with the final check. Run it again whenever you need it."
    });

    // Nobody stored the plan as a workflow, so its run offers nothing to edit and is not a legacy run.
    const runs = await page.request.get('/api/workflows/my-executions');
    const [run] = (await runs.json()).items;
    expect(run.legacy ?? false).toBe(false);
    const execution = await page.request.get(`/api/workflows/executions/${run.executionId}`);
    expect((await execution.json()).planned).toBe(true);
    await page.goto(`/workflows/executions/${run.executionId}`);
    await expect(page.getByText(t('plan.title')).first()).toBeVisible();
    await expect(page.locator('a[href*="/admin/workflows/"], a[href*="agent-plan-"]')).toHaveCount(
      0
    );
  }
});
