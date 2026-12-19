// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An agent's to-do list: for a task of three steps the agent writes a list
 * and updates it as it works. The answer's activity shows each update as a
 * checklist under its row. The stand-in model plays the agent
 * (`tests/config/e2e-scripts.mjs`, script `agent-todo`). The journey switches
 * `agents` on and creates an agent; the cleanup undoes both.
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

const created = [];
const restore = {};

defineWalkthrough({
  name: 'agent-todo-list',
  title: 'Follow the to-do list of an agent',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    while (created.length > 0) {
      const removed = await request.delete(`/api/agents/${created.pop()}`);
      if (removed.status() === 401) return;
    }
    if (restore.agents === false) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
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
    restore.agents = list.find(feature => feature.id === 'agents')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { agents: true } });
    expect(switched.ok()).toBe(true);
    const made = await page.request.post('/api/agents', {
      data: { name: text.name, goal: text.goal }
    });
    expect(made.status(), await made.text()).toBe(201);
    const agent = await made.json();
    created.push(agent.id);

    // 1 · The agent works and says what it does next.
    await d.step(1, 'The agent says what it does');
    await page.goto(`/agents/${agent.id}/chats/new`);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.type(input, `${text.task} e2e-script:agent-todo`);
    await d.click(page.getByRole('button', { name: t('chat.send') }).filter({ visible: true }));
    await expect(
      page
        .getByText(/two of them wait for us/)
        .filter({ visible: true })
        .first()
    ).toBeVisible({ timeout: 60_000 });

    // 2 · The to-do list in the answer's activity.
    await d.step(2, 'The to-do list in the activity');
    // The headline of the answer's activity opens its rows.
    const toggle = page
      .locator('button[aria-controls][aria-expanded]')
      .filter({ visible: true })
      .last();
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await d.click(toggle);
    const checklists = page.getByTestId('todo-checklist').filter({ visible: true });
    await expect(checklists).toHaveCount(2);
    await d.point(checklists.last());
    await d.pause();
    await d.shot({
      slug: '01-todo-list',
      title: 'The to-do list, as the agent updated it',
      description:
        'Each update of the list shows under its row: what is done, what the agent works on now, and what is still open.'
    });
  }
});
