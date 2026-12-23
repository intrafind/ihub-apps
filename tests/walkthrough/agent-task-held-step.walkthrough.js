// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A scheduled run of an agent read content from outside (here: an email) and
 * then wants to send something. It does not send it on its own: the task's
 * page asks the owner, says why, shows the values, and offers no "Always
 * allow". Approving runs that one call once.
 *
 * The agent and the task are created through the API. The run that waits is
 * shown from a stubbed answer of the task's runs: the stub model of the
 * end-to-end stack cannot read mail. The cleanup deletes the task and the
 * agent and restores the feature.
 */

const TEXTS = {
  en: {
    agent: 'Inbox helper',
    goal: 'Answer the team inbox.',
    task: 'Answer new mail',
    args: { to: 'team@example.com', subject: 'Re: Delivery dates' }
  },
  de: {
    agent: 'Posteingangshilfe',
    goal: 'Beantworte den Team-Posteingang.',
    task: 'Neue E-Mails beantworten',
    args: { to: 'team@example.com', subject: 'AW: Liefertermine' }
  }
};

const agents = [];
const tasks = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-task-held-step',
  title: 'A scheduled agent asks before it sends',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    while (tasks.length > 0) {
      const deleted = await request.delete(`/api/schedules/${tasks.at(-1)}?deleteChats=1`);
      if (!deleted.ok() && deleted.status() !== 404 && deleted.status() !== 401) {
        throw new Error(`Deleting a schedule failed: HTTP ${deleted.status()}`);
      }
      tasks.pop();
    }
    while (agents.length > 0) {
      const removed = await request.delete(`/api/agents/${agents.at(-1)}`);
      if (!removed.ok() && removed.status() !== 404 && removed.status() !== 401) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
      agents.pop();
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok() && restored.status() !== 401)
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
        agentId: agent.id,
        instructions: 'Read the new mail in the team inbox and answer it.',
        schedule: { type: 'weekdays', time: '08:00' }
      }
    });
    expect(created.status(), 'create the schedule').toBe(201);
    const task = await created.json();
    tasks.push(task.id);

    // The run that waits: it read an email, then wanted to send a reply.
    const now = Date.now();
    await page.route(`**/api/schedules/${task.id}/runs*`, route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [
            {
              id: 'run-held',
              taskId: task.id,
              status: 'awaiting_approval',
              trigger: 'schedule',
              scheduledFor: new Date(now - 5 * 60_000).toISOString(),
              startedAt: new Date(now - 5 * 60_000).toISOString(),
              approval: {
                interactionId: 'int-held',
                toolId: 'send_mail',
                args: text.args,
                requestedAt: new Date(now - 4 * 60_000).toISOString(),
                expiresAt: new Date(now + 20 * 3_600_000).toISOString(),
                status: 'pending',
                parked: true
              }
            }
          ],
          nextCursor: null
        })
      })
    );

    // 1 · The task's page asks before the reply goes out.
    await page.goto(`/scheduled/${task.id}`);
    await expect(page.getByRole('heading', { name: text.task })).toBeVisible();
    const held = page.getByTestId('approval-parked');
    await expect(held).toHaveText(t('scheduledTasks.approval.parked'));
    await expect(page.getByLabel(t('scheduledTasks.approval.alwaysAllow'))).toHaveCount(0);
    await d.step(1, 'The run asks before it sends');
    await held.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-asks',
      title: 'The run asks before it sends',
      description:
        'The run read an email, then wanted to send a reply. It waits for you, says why, and shows the values. Approving sends exactly this once; there is no Always allow.'
    });
  }
});
