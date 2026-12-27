// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A run of an agent that failed: the agent's page says so, and what to do, in
 * the person's language. These texts are written by iHub, not by the agent
 * (`server/services/agents/endTexts.js`). The stand-in model refuses a task
 * that contains `e2e-fail`. The journey switches the preview feature `agents`
 * on; the cleanup deletes its agent and switches the feature back.
 */

const TEXTS = {
  en: {
    name: 'Supplier check',
    goal: 'Check the open supplier invoices every Monday.',
    task: 'Check the invoices of this week (e2e-fail)'
  },
  de: {
    name: 'Lieferantenprüfung',
    goal: 'Prüfe jeden Montag die offenen Lieferantenrechnungen.',
    task: 'Prüfe die Rechnungen dieser Woche (e2e-fail)'
  }
};

const created = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-run-failed',
  title: 'A run of an agent failed',
  looks: ['de'],
  cleanup: async ({ request }) => {
    // The feature goes back also when an agent could not be deleted; that
    // failure is reported afterwards.
    let failure = null;
    while (created.length > 0 && !failure) {
      const removed = await request.delete(`/api/agents/${created.pop()}`);
      if (removed.status() === 401) return;
      if (!removed.ok() && removed.status() !== 404) {
        failure = new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok() && restored.status() !== 401 && !failure) {
        failure = new Error(`Restoring the feature failed: HTTP ${restored.status()}`);
      }
    }
    if (failure) throw failure;
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    featureWasOn =
      (await features.json()).items?.find(feature => feature.id === 'agents')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { agents: true } });
    expect(switched.ok()).toBe(true);
    const made = await page.request.post('/api/agents', {
      data: { name: text.name, goal: text.goal }
    });
    expect(made.status()).toBe(201);
    const agentId = (await made.json()).id;
    created.push(agentId);

    // 1 · A task the model refuses: the run fails.
    await page.goto(`/agents/${agentId}`);
    await expect(page.getByRole('heading', { name: text.name, level: 1 })).toBeVisible();
    await d.step(1, 'A task that fails');
    await d.type(page.getByLabel(t('agents.page.taskLabel')), text.task);
    await d.click(page.getByRole('button', { name: t('agents.page.start') }));
    await expect(page).toHaveURL(new RegExp(`/agents/${agentId}/chats/(?!new)[^/?]+$`), {
      timeout: 30_000
    });

    // 2 · The agent's page says that the run failed and what to do.
    await d.step(2, "The agent's page says what happened");
    const failed = page.getByText(t('agents.endText.result.run_failed')).first();
    await expect(async () => {
      await page.goto(`/agents/${agentId}`);
      await expect(failed).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByText(t('agents.endText.action.send_task_again')).first()).toBeVisible();
    await d.point(failed);
    await d.pause();
    await d.shot({
      slug: '01-run-failed',
      title: 'A failed run on the page of an agent',
      description:
        'The chat is listed with "needs attention", what happened and what to do. These texts are in the language of the person.'
    });
  }
});
