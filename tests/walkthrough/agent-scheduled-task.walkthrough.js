// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A scheduled task runs as an agent: on the task, "Run as an agent" picks one
 * of your agents. Each run is then a new chat of the agent, and the agent's
 * Scheduled tab lists the task with how its last run ended.
 *
 * The agent and the task are created through the API; the run answers with
 * the stub model of the end-to-end stack. The journey switches the feature
 * `agents` on; the cleanup deletes the task with its run chats and the agent,
 * and restores the feature.
 */

const TEXTS = {
  en: {
    agent: 'Team digest',
    goal: 'Keep the team up to date with a short digest.',
    task: 'Morning digest'
  },
  de: {
    agent: 'Team-Überblick',
    goal: 'Halte das Team mit einem kurzen Überblick auf dem Laufenden.',
    task: 'Morgen-Überblick'
  }
};

const agents = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-scheduled-task',
  title: 'Run a scheduled task as an agent',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    const list = await request.get('/api/schedules');
    if (list.status() === 401) return;
    if (!list.ok()) throw new Error(`Listing the schedules failed: HTTP ${list.status()}`);
    for (const task of (await list.json()).items || []) {
      const deleted = await request.delete(`/api/schedules/${task.id}?deleteChats=1`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a schedule failed: HTTP ${deleted.status()}`);
      }
    }
    while (agents.length > 0) {
      const removed = await request.delete(`/api/agents/${agents.at(-1)}`);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
      agents.pop();
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok())
        throw new Error(`Restoring the feature failed: HTTP ${restored.status()}`);
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    featureWasOn =
      (await features.json()).items?.find(feature => feature.id === 'agents')?.enabled === true;
    expect((await page.request.put('/api/admin/features', { data: { agents: true } })).ok()).toBe(
      true
    );
    const made = await page.request.post('/api/agents', {
      data: { name: text.agent, goal: text.goal }
    });
    expect(made.status()).toBe(201);
    const agent = await made.json();
    agents.push(agent.id);
    const created = await page.request.post('/api/schedules', {
      data: {
        name: text.task,
        appId: 'chat',
        instructions: 'Write what the team finished yesterday in three bullet points.',
        schedule: { type: 'weekdays', time: '08:00' }
      }
    });
    expect(created.status(), 'create the schedule').toBe(201);
    const task = await created.json();

    // 1 · On the task, "Run as an agent" picks the agent.
    await page.goto(`/scheduled/${task.id}`);
    await expect(page.getByRole('heading', { name: text.task })).toBeVisible();
    const field = page.getByTestId('task-agent');
    await expect(field.getByText(t('scheduledTasks.agent.none'), { exact: true })).toBeVisible();
    await d.step(1, 'Choose Run as an agent on the task');
    await d.click(field.getByRole('button', { name: t('scheduledTasks.agent.attach') }));
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel(t('scheduledTasks.agent.label'))).toBeVisible();
    await dialog.getByLabel(t('scheduledTasks.agent.label')).selectOption(agent.id);
    await d.pause();
    await d.shot({
      slug: '01-attach',
      title: 'Run the task as an agent',
      description:
        'The dialog lists your agents and the ones shared with you. The agent’s instructions, model, tools and memory replace the app’s.'
    });

    // 2 · The task now runs as the agent.
    await d.step(2, 'The task runs as the agent');
    await d.click(dialog.getByRole('button', { name: t('scheduledTasks.agent.attachConfirm') }));
    await expect(dialog).toBeHidden();
    await expect(field.getByRole('link', { name: text.agent })).toBeVisible();
    await field.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '02-attached',
      title: 'Runs as the agent',
      description:
        'The task names its agent with a link. Each run is a new chat of the agent that knows how the last run ended. Detach goes back to the app.'
    });

    // 3 · A run: its chat is the agent's.
    await d.step(3, 'Run it now');
    await d.click(page.getByRole('button', { name: t('scheduledTasks.runNow') }));
    const done = page.locator('[data-testid="run-state-badge"][data-state="done"]').first();
    await expect(done).toBeVisible({ timeout: 60_000 });
    const openChat = page.getByRole('link', { name: t('scheduledTasks.openChat') }).first();
    await expect(openChat).toHaveAttribute('href', new RegExp(`/agents/${agent.id}/chats/`));
    await done.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-run',
      title: 'A run as the agent',
      description: 'The run finished; Open chat opens it as a chat of the agent.'
    });

    // 4 · The agent's Scheduled tab lists the task.
    await d.step(4, 'The agent lists the task on its Scheduled tab');
    await page.goto(`/agents/${agent.id}?tab=scheduled`);
    const list = page.getByTestId('agent-scheduled-list');
    await expect(list.getByRole('link', { name: text.task })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-agent-scheduled',
      title: 'The agent’s Scheduled tab',
      description:
        'Your tasks that run as the agent, with their schedule and how the last run ended.'
    });
  }
});
