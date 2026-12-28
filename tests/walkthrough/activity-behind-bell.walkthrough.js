// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Activity behind the bell: with notifications on, the sidebar has no Activity
 * entry. The bell counts the question a workflow asks the person's group, its
 * panel shows that question and what runs now, and "Answer" opens the Activity
 * page, where the answer takes the number off the bell.
 *
 * The workflow calls no model; the running task gets a slow answer from the
 * stub model. The cleanup deletes both and switches the features off again.
 */

const WORKFLOW_ID = 'walkthrough-bell-approval';
const TASK = { en: 'Morning digest', de: 'Morgenüberblick' };
const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Send an offer', de: 'Angebot senden' },
  description: { en: 'Asks before an offer goes out.', de: 'Fragt vor dem Versand.' },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        customer: { type: 'text', required: true, label: { en: 'Customer', de: 'Kunde' } }
      }
    },
    {
      id: 'approve',
      kind: 'ask-person',
      title: { en: 'Approve the offer', de: 'Angebot freigeben' },
      question: 'May the offer go to {{customer}}?',
      variables: { customer: { ref: 'input.customer' } },
      answer: 'text',
      approvers: ['admins']
    },
    {
      id: 'note',
      kind: 'write-result',
      title: { en: 'Write the note', de: 'Notiz schreiben' },
      name: 'offer.md',
      template: 'Approval: {{answer}}',
      variables: { answer: 'steps.approve.output.answer' },
      after: ['approve']
    }
  ],
  results: { note: 'steps.note.output.artifact' }
};

defineWalkthrough({
  name: 'activity-behind-bell',
  title: 'Activity is behind the bell',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const tasks = await request.get('/api/schedules');
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (tasks.status() === 401) return;
    for (const task of (await tasks.json()).items || []) {
      await request.delete(`/api/schedules/${task.id}?deleteChats=1`);
    }
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (![204, 404].includes(removed.status())) {
      throw new Error(`Deleting the workflow failed: HTTP ${removed.status()}`);
    }
    const notifications = await request.get('/api/notifications?limit=100');
    if (notifications.ok()) {
      for (const item of (await notifications.json()).items || []) {
        await request.delete(`/api/notifications/${item.id}`);
      }
    }
    const off = await request.put('/api/admin/features', {
      data: { workflows: false, notifications: false }
    });
    if (!off.ok()) throw new Error(`Switching the features off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t, look }) => {
    const language = look.language === 'de' ? 'de' : 'en';
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    // Activity follows Workflows; a value of its own would outlive this journey.
    const on = await request.put('/api/admin/features', {
      data: { workflows: true, notifications: true }
    });
    expect(on.ok(), 'switch the features on').toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    expect((await request.post('/api/workflows', { data: WORKFLOW })).status(), 'save').toBe(201);
    const started = await request.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
      data: { initialData: { customer: 'ACME' } }
    });
    expect(started.ok(), 'start the workflow').toBe(true);
    const created = await request.post('/api/schedules', {
      data: {
        name: TASK[language],
        appId: 'chat',
        instructions: 'e2e-slow:1000:90',
        schedule: { type: 'weekdays', time: '08:00' }
      }
    });
    expect(created.status(), 'create the task').toBe(201);
    const { id } = await created.json();
    expect((await request.post(`/api/schedules/${id}/_run`)).ok(), 'run the task').toBe(true);

    // 1 · The bell counts the question for the group.
    await page.goto('/apps');
    const bell = page.getByTestId('notification-bell').filter({ visible: true }).first();
    await expect(bell.getByTestId('notification-bell-count')).toHaveText('1', { timeout: 20_000 });
    await expect(page.getByTestId('sidebar-activity')).toHaveCount(0);
    await d.step(1, 'The bell counts what waits for you and your groups');
    await d.click(bell);
    const panel = page.getByTestId('notification-panel');
    await expect(panel.getByTestId('notification-group-question')).toBeVisible();
    await expect(panel.getByTestId('notification-running-row')).toBeVisible({ timeout: 20_000 });
    await d.pause();
    await d.shot({
      slug: '01-panel',
      title: 'What waits and what runs, behind the bell',
      description:
        'The sidebar has no Activity entry any more. The panel of the bell shows the question a workflow asks the group, what is running now, and a link to the Activity page.'
    });

    // 2 · Answer opens the Activity page.
    await d.step(2, 'Answer opens the Activity page');
    await d.click(panel.getByRole('link', { name: t('notifications.answer'), exact: true }));
    await expect(page).toHaveURL(/\/activity$/);
    const card = page.getByTestId('activity-approval').first();
    await expect(card.getByText('May the offer go to ACME?')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-activity',
      title: 'The Activity page',
      description:
        'The question is answered here. The bell is highlighted, because it is the way to this page.'
    });

    // 3 · The number goes once it is answered.
    await d.step(3, 'Once it is answered, the number is gone');
    await d.type(card.getByRole('textbox'), language === 'de' ? 'Ja, freigegeben' : 'Yes');
    await d.click(card.getByRole('button', { name: t('workflows.checkpoint.submit') }));
    await expect(page.getByTestId('activity-approvals')).toBeHidden({ timeout: 20_000 });
    await expect(bell.getByTestId('notification-bell-count')).toHaveCount(0);
    await d.pause();
  }
});
