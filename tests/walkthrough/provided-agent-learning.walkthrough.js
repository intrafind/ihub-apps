// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A provided agent learns from its runs: under Admin → Agents its publisher
 * turns learning on below the form, lets the agent look through the runs of
 * the people who use it, and decides the lesson it proposes. The panel says
 * that a provided agent learns only rules, never from what people wrote, and
 * links none of their runs.
 *
 * The agent and three finished chats are created through the API; the runs and
 * the learning pass answer with the stub model of the end-to-end stack. The
 * journey switches the features `agents` and `agentLearning` on; the cleanup
 * deletes the agent and restores the features.
 */

const TEXTS = {
  en: {
    agent: 'Sales report helper',
    goal: 'Write the sales reports of the team.',
    tasks: ['Write the sales report.', 'Make the report again.', 'I need the report.']
  },
  de: {
    agent: 'Vertriebsberichte',
    goal: 'Schreibe die Vertriebsberichte des Teams.',
    tasks: [
      'Schreibe den Vertriebsbericht.',
      'Mach den Bericht noch einmal.',
      'Ich brauche den Bericht.'
    ]
  }
};

const FEATURES = ['agents', 'agentLearning'];

let agentId = null;
let featuresBefore = {};

defineWalkthrough({
  name: 'provided-agent-learning',
  title: 'Let a provided agent learn',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    if (agentId) {
      const removed = await request.delete(`/api/admin/agents/${agentId}`);
      if (removed.status() === 401) return;
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
      agentId = null;
    }
    const restore = Object.fromEntries(
      FEATURES.filter(id => featuresBefore[id] !== true).map(id => [id, false])
    );
    if (Object.keys(restore).length > 0) {
      const restored = await request.put('/api/admin/features', { data: restore });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the features failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language] || TEXTS.en;
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    const items = (await features.json()).items || [];
    featuresBefore = Object.fromEntries(
      FEATURES.map(id => [id, items.find(feature => feature.id === id)?.enabled === true])
    );
    const switched = await page.request.put('/api/admin/features', {
      data: Object.fromEntries(FEATURES.map(id => [id, true]))
    });
    expect(switched.ok()).toBe(true);

    const created = await page.request.post('/api/admin/agents', {
      data: { name: text.agent, goal: text.goal, access: { groups: ['authenticated'] } }
    });
    expect(created.status(), await created.text()).toBe(201);
    agentId = (await created.json()).id;

    // Three finished runs of a person who uses it.
    for (const task of text.tasks) {
      const chat = await page.request.post(`/api/agents/${agentId}/chats`, { data: {} });
      expect(chat.status(), await chat.text()).toBe(201);
      const { chatId } = await chat.json();
      const sent = await page.request.post(`/api/chats/${chatId}/messages`, {
        data: { appId: agentId, message: { role: 'user', content: task } }
      });
      expect(sent.status(), await sent.text()).toBeLessThan(300);
    }
    await expect
      .poll(
        async () => {
          const chats = await page.request.get(`/api/agents/${agentId}/chats`);
          const list = (await chats.json()).items || [];
          return list.filter(entry => entry.endState).length;
        },
        { timeout: 30_000 }
      )
      .toBe(text.tasks.length);

    // 1 · Below the agent's form: learning, decided by its publishers.
    await page.goto(`/admin/agents/${agentId}/edit`);
    const panel = page.getByTestId('provided-agent-lessons');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    const toggle = panel.getByRole('checkbox', { name: t('agents.lessons.enabled') });
    await expect(toggle).not.toBeChecked();
    await d.step(1, 'Turn learning on below the agent’s form');
    await toggle.scrollIntoViewIfNeeded();
    await d.click(toggle);
    await expect(toggle).toBeChecked();
    await expect(panel.getByText(t('agents.lessons.providedHint'))).toBeVisible();
    await panel
      .getByRole('heading', { name: t('agents.lessons.title') })
      .evaluate(heading => heading.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-learning-on',
      title: 'A provided agent learns',
      description:
        'Under Admin → Agents, below the form. The agent learns only rules for its instructions, from how the runs of the people who use it ended, never from what they wrote.'
    });

    // 2 · Look through the runs: a rule to decide, with no links into people's chats.
    await d.step(2, 'Look for lessons and decide');
    await d.click(panel.getByRole('button', { name: t('agents.lessons.collect') }));
    const approve = panel.getByRole('button', { name: t('agents.lessons.approve') });
    await expect(approve).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByRole('link')).toHaveCount(0);
    await approve.scrollIntoViewIfNeeded();
    await d.point(approve);
    await d.pause();
    await d.shot({
      slug: '02-proposal',
      title: 'A rule to decide',
      description:
        'The agent proposes a rule and says in how many runs it saw it, without links to the chats of the people who use it. Approving adds it to the instructions as a new version.'
    });
  }
});
