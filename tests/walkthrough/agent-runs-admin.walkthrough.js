// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An administrator sees which agent a run belongs to: Admin → Runs has a
 * column and a filter "Agent", and the details of a run name its agent, who
 * can use it and as whom it runs.
 *
 * Three tasks run once before the journey, with the stub model of the
 * end-to-end stack: one as a personal agent, one as a provided agent with its
 * own identity, one without an agent. The cleanup deletes the tasks and the
 * agents and restores the feature `agents`.
 */

const TEXTS = {
  en: {
    personal: 'Contract watch',
    provided: 'Weekly market report',
    goal: 'Sum up what changed since last time.',
    tasks: ['Check the contracts', 'Market report', 'Morning summary']
  },
  de: {
    personal: 'Vertragswächter',
    provided: 'Wöchentlicher Marktbericht',
    goal: 'Fasse zusammen, was sich seit dem letzten Mal geändert hat.',
    tasks: ['Verträge prüfen', 'Marktbericht', 'Morgenüberblick']
  }
};

const made = { personal: [], provided: [], tasks: [] };
let featureWasOn = false;

async function removeAll(request, path, ids) {
  while (ids.length > 0) {
    const removed = await request.delete(path(ids.at(-1)));
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting ${path(ids.at(-1))} failed: HTTP ${removed.status()}`);
    }
    ids.pop();
  }
}

defineWalkthrough({
  name: 'agent-runs-admin',
  title: 'See which agent a run belongs to',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    await removeAll(request, id => `/api/schedules/${id}?deleteChats=1`, made.tasks);
    await removeAll(request, id => `/api/agents/${id}`, made.personal);
    await removeAll(request, id => `/api/admin/agents/${id}`, made.provided);
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the feature failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    const { request } = page;
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await (await request.get('/api/admin/features')).json();
    featureWasOn = features.items?.find(feature => feature.id === 'agents')?.enabled === true;
    expect((await request.put('/api/admin/features', { data: { agents: true } })).ok()).toBe(true);

    const create = async (path, data) => {
      const response = await request.post(path, { data });
      expect(response.status(), `${path}: ${await response.text()}`).toBe(201);
      return (await response.json()).id;
    };
    const personal = await create('/api/agents', { name: text.personal, goal: text.goal });
    made.personal.push(personal);
    const groups = await (await request.get('/api/admin/agents/identity-groups')).json();
    const provided = await create('/api/admin/agents', {
      name: text.provided,
      goal: text.goal,
      access: { groups: ['admins'] },
      identity: { mode: 'own', groups: [groups.items[0].id] }
    });
    made.provided.push(provided);
    for (const [index, agentId] of [personal, provided, null].entries()) {
      const task = await create('/api/schedules', {
        name: text.tasks[index],
        appId: 'chat',
        instructions: 'Write three bullet points.',
        schedule: { type: 'weekdays', time: '08:00' },
        ...(agentId ? { agentId } : {})
      });
      made.tasks.push(task);
      const run = await request.post(`/api/schedules/${task}/_run`);
      expect(run.ok(), `run ${task}: ${await run.text()}`).toBe(true);
    }
    const doneOf = async agentId => {
      const { items } = await (await request.get(`/api/admin/runs?agentId=${agentId}`)).json();
      return items.filter(item => item.kind === 'scheduled').map(item => item.state);
    };
    await expect.poll(() => doneOf(personal), { timeout: 60_000 }).toEqual(['done']);
    await expect.poll(() => doneOf(provided), { timeout: 60_000 }).toEqual(['done']);

    // 1 · The list names the agent of each run.
    await page.goto('/admin/runs?kind=scheduled');
    const table = page.getByRole('table');
    await expect(table.getByText(text.personal, { exact: true }).first()).toBeVisible({
      timeout: 20_000
    });
    await d.step(1, 'Open Admin → Runs');
    await d.pause();
    await d.shot({
      slug: '01-agent-column',
      title: 'The agent of each run',
      description:
        'The column Agent names the agent. A run of an agent with its own identity shows the agent under User, not the admin who set it up.'
    });

    // 2 · Only the runs of one agent.
    await d.step(2, 'Show only the runs of one agent');
    await page.getByLabel(t('admin.runs.filters.agent'), { exact: true }).selectOption(provided);
    await expect(page).toHaveURL(new RegExp(`agentId=${provided}`));
    await expect(table.getByRole('row')).toHaveCount(2);
    await d.pause();
    await d.shot({
      slug: '02-agent-filter',
      title: 'Only one agent',
      description: 'The filter Agent keeps the runs of one agent, however they started.'
    });

    // 3 · The details name the agent, its reach and as whom it runs.
    await d.step(3, 'Show the details of a run');
    await d.click(table.getByRole('button', { name: t('admin.runs.details.open') }).first());
    const drawer = page.getByTestId('run-detail-drawer');
    await expect(drawer.getByTestId('run-detail-agent')).toContainText(text.provided);
    await d.pause();
    await d.shot({
      slug: '03-run-details',
      title: 'The details of the run',
      description:
        'The details name the agent, say that it is provided, and who set up the task of an agent that runs as itself.'
    });
  }
});
