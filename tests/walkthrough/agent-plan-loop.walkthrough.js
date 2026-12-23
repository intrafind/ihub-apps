// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A plan with a loop and a branch: the agent asks a question, takes one arm on
 * the answer and works through a list an earlier step returns, item by item.
 * The approval card shows the steps of each loop under it and what the branch
 * decides on. The stand-in model writes the plan (`tests/config/e2e-scripts.mjs`,
 * script `agent-plan-loop`). The journey switches `agents` and
 * `agentPlannedMode` on and creates the agent; the cleanup undoes both.
 */

const TEXTS = {
  en: {
    name: 'Reply drafts',
    goal: 'Draft replies to the customers with open tickets.',
    task: 'Draft a reply to every customer with an open ticket'
  },
  de: {
    name: 'Antwortentwürfe',
    goal: 'Entwirf Antworten an die Kunden mit offenen Tickets.',
    task: 'Entwirf eine Antwort an jeden Kunden mit offenem Ticket'
  }
};

const FEATURES = ['agents', 'agentPlannedMode'];
const created = [];
const restore = {};

defineWalkthrough({
  name: 'agent-plan-loop',
  title: 'A plan with a loop and a branch',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    while (created.length > 0) {
      const removed = await request.delete(`/api/agents/${created.pop()}`);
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
    const list = (await features.json()).features || [];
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
        planApproval: { required: true, coversLaterChanges: false }
      }
    });
    expect(made.status(), await made.text()).toBe(201);
    const agent = await made.json();
    created.push(agent.id);

    // 1 · The plan: a question, a branch on its answer, and a loop per arm.
    await d.step(1, 'A plan with a loop and a branch');
    await page.goto(`/agents/${agent.id}/chats/new`);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.type(input, `${text.task} e2e-script:agent-plan-loop`);
    await d.click(page.getByRole('button', { name: t('chat.send') }).filter({ visible: true }));
    const card = page.getByTestId('plan-approval-card').filter({ visible: true });
    await expect(card.first()).toBeVisible({ timeout: 60_000 });
    await expect(card.first()).toContainText(/4\.1\./);
    await expect(card.first().getByTestId('plan-approve')).toBeVisible();
    await card.first().evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(card.first());
    await d.pause();
    await d.shot({
      slug: '01-plan-with-loop',
      title: 'A plan with a loop and a branch',
      description:
        'The steps of each loop are listed under it (4.1, 5.1). The branch says which answer takes which steps. Each loop is counted with five items in the estimate.'
    });

    // What the person writes in the message box goes to the agent as changes to the plan.
    await input.fill('Only customers with an old ticket');
    await input.press('ControlOrMeta+Enter');
    await expect(card.first().getByTestId('plan-approval-decision')).toContainText(
      t('plan.approval.decided.changes')
    );
  }
});
