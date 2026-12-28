// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An agent works on a schedule: its Scheduled tab offers "Schedule this agent",
 * which opens the task form with the agent chosen. Each run is a new chat of
 * the agent, and the tab lists the task with how its last run ended. The form
 * of a new task asks what should run, an app or an agent.
 *
 * The agent is created through the API; the run answers with the stub model of
 * the end-to-end stack. The journey switches the feature
 * `agents` on; the cleanup deletes the task with its run chats and the agent,
 * and restores the feature.
 */

const TEXTS = {
  en: {
    agent: 'Team digest',
    goal: 'Keep the team up to date with a short digest.',
    task: 'Morning digest',
    instructions: 'Write what the team finished yesterday in three bullet points.'
  },
  de: {
    agent: 'Team-Überblick',
    goal: 'Halte das Team mit einem kurzen Überblick auf dem Laufenden.',
    task: 'Morgen-Überblick',
    instructions: 'Schreibe in drei Stichpunkten, was das Team gestern fertiggestellt hat.'
  }
};

const agents = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-scheduled-task',
  title: 'Schedule an agent',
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

    // 1 · The agent's Scheduled tab offers to schedule it.
    await page.goto(`/agents/${agent.id}?tab=scheduled`);
    const schedule = page.getByTestId('schedule-agent');
    await expect(schedule).toBeVisible();
    await schedule.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'Open the Scheduled tab of the agent');
    await d.pause();
    await d.shot({
      slug: '01-schedule-agent',
      title: 'Schedule this agent',
      description: 'The Scheduled tab of an agent without a schedule offers to schedule it.'
    });

    // 2 · The form has the agent chosen: no app, model or tools to set.
    await d.step(2, 'Say what the agent should do, and when');
    await d.click(schedule);
    await expect(page.getByTestId('task-agent-picker')).toContainText(text.agent);
    await d.type(page.getByLabel(t('scheduledTasks.fields.name'), { exact: true }), text.task);
    await d.type(page.getByLabel(t('scheduledTasks.agent.instructions')), text.instructions);
    await expect(page.locator('#task-app')).toHaveCount(0);
    await page
      .getByTestId('task-agent-picker')
      .evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '02-form',
      title: 'The task of the agent',
      description:
        'The agent is chosen already. It brings its own model and tools, so the form asks only for its task, sources and schedule.'
    });

    // 3 · The saved task names its agent.
    await d.step(3, 'Create the task');
    await d.click(page.getByRole('button', { name: t('scheduledTasks.create') }));
    await expect(page.getByRole('heading', { name: text.task })).toBeVisible();
    await expect(
      page.getByTestId('task-agent').getByRole('link', { name: text.agent })
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-task',
      title: 'A scheduled task that runs an agent',
      description: 'The task names its agent with a link, where a task of an app names the app.'
    });

    // 4 · A run: its chat is the agent's.
    await d.step(4, 'Run it now');
    await d.click(page.getByRole('button', { name: t('scheduledTasks.runNow') }));
    const done = page.locator('[data-testid="run-state-badge"][data-state="done"]').first();
    await expect(done).toBeVisible({ timeout: 60_000 });
    const openChat = page.getByRole('link', { name: t('scheduledTasks.openChat') }).first();
    await expect(openChat).toHaveAttribute('href', new RegExp(`/agents/${agent.id}/chats/`));

    // 5 · The agent's Scheduled tab lists the task.
    await d.step(5, 'The agent lists the task on its Scheduled tab');
    await page.goto(`/agents/${agent.id}?tab=scheduled`);
    const list = page.getByTestId('agent-scheduled-list');
    await expect(list.getByRole('link', { name: text.task })).toBeVisible();
    await list.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '04-agent-scheduled',
      title: 'The agent’s Scheduled tab',
      description: 'Your schedules of the agent, with when they run and how the last run ended.'
    });

    // 6 · A new task from Scheduled asks what should run.
    await d.step(6, 'A new task runs an app or an agent');
    await page.goto('/scheduled/new');
    const target = page.getByTestId('task-target');
    await d.click(target.getByText(t('scheduledTasks.target.agent'), { exact: true }));
    await d.click(page.locator('#task-agent'));
    await expect(page.getByRole('option', { name: text.agent })).toBeVisible();
    await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '05-new-task',
      title: 'What should run?',
      description: 'A new task runs an app or an agent; the list holds your agents and shared ones.'
    });
  }
});
