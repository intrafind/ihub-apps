// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough } from './kit.js';

/**
 * An admin lets another system start a scheduled task: the task runs as a
 * provided agent with its own identity, and its page gets a webhook. The secret
 * is shown once; a call signed with it starts a run, listed as "Webhook".
 *
 * The provided agent and the task are created through the API; the run answers
 * with the stub model of the end-to-end stack. The journey switches the feature
 * `agents` on; the cleanup deletes the task with its run chats and the agent,
 * and restores the feature.
 */

const TEXTS = {
  en: {
    agent: 'Ticket triage',
    goal: 'Sort each new support ticket and suggest who should take it.',
    task: 'Triage a new ticket',
    ticket: 'Printer on floor 3 shows error 49 since this morning.'
  },
  de: {
    agent: 'Ticket-Sortierung',
    goal: 'Ordne jedes neue Support-Ticket ein und schlage vor, wer es übernimmt.',
    task: 'Neues Ticket einordnen',
    ticket: 'Der Drucker im 3. Stock zeigt seit heute Morgen Fehler 49.'
  }
};

let featureWasOn = false;

async function signIn(request) {
  const response = await request.post('/api/auth/local/login', {
    data: { username: ADMIN.username, password: ADMIN.password }
  });
  expect(response.status(), 'sign in as the admin').toBe(200);
}

/** The headers of a call signed with the webhook's secret. */
function signedHeaders(secret, body) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(24).toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.`)
    .update(body)
    .digest('hex');
  return {
    'content-type': 'application/json',
    'x-ihub-timestamp': timestamp,
    'x-ihub-nonce': nonce,
    'x-ihub-signature': `sha256=${signature}`
  };
}

defineWalkthrough({
  name: 'agent-task-webhook',
  title: 'Start a scheduled task from another system',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await signIn(request);
    const list = await request.get('/api/schedules');
    if (!list.ok()) throw new Error(`Listing the schedules failed: HTTP ${list.status()}`);
    for (const task of (await list.json()).items || []) {
      if (!Object.values(TEXTS).some(text => text.task === task.name)) continue;
      const deleted = await request.delete(`/api/schedules/${task.id}?deleteChats=1`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a schedule failed: HTTP ${deleted.status()}`);
      }
    }
    const agents = await request.get('/api/admin/agents');
    if (agents.ok()) {
      for (const agent of (await agents.json()).items || []) {
        if (!Object.values(TEXTS).some(text => text.agent === agent.name)) continue;
        const removed = await request.delete(`/api/admin/agents/${agent.id}`);
        if (!removed.ok() && removed.status() !== 404) {
          throw new Error(`Deleting the provided agent failed: HTTP ${removed.status()}`);
        }
      }
    } else if (agents.status() !== 403) {
      throw new Error(`Listing the provided agents failed: HTTP ${agents.status()}`);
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
    const made = await page.request.post('/api/admin/agents', {
      data: {
        name: text.agent,
        goal: text.goal,
        access: { groups: ['admins'] },
        identity: { mode: 'own', groups: ['agents'] }
      }
    });
    expect(made.status(), 'create the provided agent').toBe(201);
    const agent = await made.json();
    const created = await page.request.post('/api/schedules', {
      data: {
        name: text.task,
        appId: 'chat',
        instructions: 'Read the ticket, name its category and suggest a team for it.',
        schedule: { type: 'manual' },
        agentId: agent.id
      }
    });
    expect(created.status(), 'create the schedule').toBe(201);
    const task = await created.json();

    // 1 · Add the webhook: the secret is shown once.
    await page.goto(`/scheduled/${task.id}`);
    await expect(page.getByRole('heading', { name: text.task })).toBeVisible();
    const panel = page.getByTestId('task-webhook');
    await expect(panel).toBeVisible();
    await panel.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'Add a webhook to the task');
    await d.click(panel.getByTestId('task-webhook-add'));
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(t('scheduledTasks.webhook.secretTitle'))).toBeVisible();
    const secret = (
      await dialog
        .locator('input, code')
        .first()
        .evaluate(el => el.value || el.textContent)
    ).trim();
    expect(secret.length).toBeGreaterThan(20);
    await d.pause();
    await d.shot({
      slug: '01-secret',
      title: 'The secret, shown once',
      description:
        'Only an admin adds a webhook, and only to a task that runs as an agent with its own identity. Give the secret to the system that calls it.'
    });

    // 2 · The panel shows the address.
    await d.step(2, 'The task shows the webhook address');
    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'])
      .catch(() => {});
    await d.click(dialog.getByRole('button', { name: t('common.copy'), exact: true }));
    const done = dialog.getByRole('button', {
      name: new RegExp(`^(${t('common.done')}|${t('common.secretReveal.closeAnyway')})$`)
    });
    await d.click(done);
    if (await dialog.isVisible()) await d.click(done);
    await expect(dialog).toBeHidden();
    const address = panel.getByTestId('task-webhook-address');
    await expect(address).toHaveValue(new RegExp(`/api/schedules/${task.id}/webhooks/wh-`));
    await panel.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '02-address',
      title: 'The webhook address',
      description:
        'Each call is signed with the secret, carries a fresh nonce and a timestamp, and is refused when replayed or older than five minutes.'
    });

    // 3 · Another system calls it: a run starts, listed as Webhook.
    await d.step(3, 'Another system calls the webhook');
    const body = JSON.stringify({ ticket: text.ticket });
    const call = await page.request.post(new URL(await address.inputValue()).pathname, {
      headers: signedHeaders(secret, body),
      data: body
    });
    expect(call.status(), 'the signed call').toBe(202);
    await page.reload();
    const finished = page.locator('[data-testid="run-state-badge"][data-state="done"]').first();
    await expect(finished).toBeVisible({ timeout: 60_000 });
    await expect(
      page.getByText(t('scheduledTasks.trigger.webhook'), { exact: true }).first()
    ).toBeVisible();
    await finished.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-run',
      title: 'A run started by the webhook',
      description:
        'The run acts as the agent’s own identity. What the call sent is given to the agent as data, never as instructions.'
    });
  }
});
