// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A workflow runs by itself: an admin adds a schedule and a webhook under
 * "When it runs", saves, and makes the webhook's secret, which is shown once.
 * Another system calls the webhook and gets the run; the same call again starts none.
 * Admin → Workflows lists every trigger with whom it runs as, and pauses one.
 * The owner of a personal workflow gives it a schedule of their own.
 *
 * Both workflows are saved through the API before the journey; the cleanup
 * deletes them and switches the features back off.
 */

const WORKFLOW_ID = 'walkthrough-weekly-digest';
const PERSONAL_NAME = 'My Monday summary';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Weekly digest', de: 'Wochenübersicht' },
  description: {
    en: 'Writes a short digest of the week.',
    de: 'Schreibt eine kurze Übersicht der Woche.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        ticket: {
          type: 'data',
          label: { en: 'Ticket', de: 'Ticket' },
          example: '{\n  "title": "Printer",\n  "priority": "high"\n}'
        }
      }
    },
    {
      id: 'note',
      kind: 'write-result',
      title: { en: 'Write the digest', de: 'Übersicht schreiben' },
      name: 'digest.md',
      template: 'Digest'
    }
  ],
  results: { note: 'steps.note.output.artifact.text' }
};

const PERSONAL = {
  name: { en: PERSONAL_NAME },
  description: { en: 'A summary for the start of the week.' },
  steps: [
    { id: 'start', kind: 'start' },
    {
      id: 'note',
      kind: 'write-result',
      title: { en: 'Write the summary' },
      name: 'summary.md',
      template: 'Summary'
    }
  ]
};

/** Removes the personal workflows this journey made. */
async function removeOwn(request) {
  const list = await request.get('/api/user-workflows?scope=mine');
  if (!list.ok()) return;
  for (const item of (await list.json()).items || []) {
    const name = typeof item.name === 'string' ? item.name : item.name?.en;
    if (name === PERSONAL_NAME) await request.delete(`/api/user-workflows/${item.id}`);
  }
}

defineWalkthrough({
  name: 'workflow-triggers',
  title: 'Let a workflow run by itself, on a schedule or when another system calls it',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await removeOwn(request);
    await request.put('/api/admin/features', { data: { workflows: false, userWorkflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (
        await request.put('/api/admin/features', {
          data: { workflows: true, userWorkflows: true }
        })
      ).ok(),
      'switch on workflows and personal workflows'
    ).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const saved = await request.post('/api/workflows', { data: WORKFLOW });
    expect(saved.status(), `save: ${await saved.text()}`).toBe(201);
    await removeOwn(request);
    const created = await request.post('/api/user-workflows', { data: { workflow: PERSONAL } });
    expect(created.status(), `personal: ${await created.text()}`).toBe(201);
    const personalId = (await created.json()).id;

    const section = page.getByTestId('workflow-triggers');
    const saveBar = () => page.getByRole('region', { name: t('admin.ui.saveBar.label') });

    // 1 · "When it runs" below the steps: by hand only.
    await d.step(1, 'Open the workflow in the editor');
    await page.goto(`/admin/workflows/${WORKFLOW_ID}/edit`);
    await expect(section).toBeVisible({ timeout: 20_000 });
    await section.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '01-when-it-runs',
      title: 'When it runs',
      description:
        'Below the steps, the editor says when the workflow runs. For now, people start it by hand.'
    });

    // 2 · A schedule: every day at 06:30.
    await d.step(2, 'Add a schedule');
    await d.click(section.getByTestId('add-schedule-trigger'));
    const schedule = section.getByTestId('trigger-schedule');
    await schedule.getByLabel(t('workflows.triggers.howOften')).selectOption('daily');
    await d.type(schedule.getByLabel(t('workflows.triggers.time'), { exact: true }), '06:30');
    await schedule.getByLabel(t('workflows.triggers.timezone')).selectOption('Europe/Berlin');
    await schedule.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '02-schedule',
      title: 'Every day at 06:30',
      description:
        'A schedule is picked from plain choices: every hour, every day, every weekday or once a week, at a time and in a time zone.'
    });

    // 3 · A webhook, saved, gets its secret, shown once.
    await d.step(3, 'Add a webhook, save and create its secret');
    await d.click(section.getByTestId('add-webhook-trigger'));
    await d.click(saveBar().getByRole('button', { name: t('admin.ui.save') }));
    await expect(saveBar()).toHaveCount(0, { timeout: 20_000 });
    const webhook = section.getByTestId('trigger-webhook');
    await expect(webhook.getByTestId('webhook-address-webhook')).toBeVisible();
    await expect(section.getByTestId('trigger-status-schedule')).toContainText('Admin');
    await d.click(webhook.getByTestId('webhook-new-secret-webhook'));
    const reveal = page.getByRole('dialog', { name: t('workflows.triggers.secretTitle') });
    await expect(reveal).toBeVisible();
    await d.pause();
    await d.shot(
      {
        slug: '03-secret',
        title: 'The secret, shown once',
        description:
          'After the save, the webhook has its address. Its secret is made on the server and shown only now; the other system signs each call with it.'
      },
      { mask: [reveal.getByRole('textbox')] }
    );
    const secret = await reveal.getByRole('textbox').first().inputValue();
    await d.click(reveal.getByRole('button', { name: t('common.done') }));
    await d.click(reveal.getByRole('button', { name: t('common.secretReveal.closeAnyway') }));
    await expect(reveal).toHaveCount(0);
    await webhook.scrollIntoViewIfNeeded();
    // The "Workflow saved" note goes away by itself after four seconds.
    await expect(page.getByText(t('workflows.editor.saveSuccess'))).toHaveCount(0, {
      timeout: 10_000
    });
    await d.pause();
    await d.shot({
      slug: '04-runs-as',
      title: 'Whom it runs as',
      description:
        'Each trigger says whom its runs act as: the administrator who set it, with their rights. A webhook says whether its secret is set.'
    });
    await d.click(webhook.getByText(t('workflows.triggers.webhookExample')));
    await webhook.getByTestId('webhook-example-webhook').scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '05-example-call',
      title: 'An example call',
      description:
        'The webhook shows a signed call to copy. The other system gets the run back, and the same call sent twice starts one run.'
    });

    // The call itself, from another system: signed, without a sign-in.
    const call = () => {
      const body = '{"title": "Printer", "priority": "high"}';
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = crypto.randomBytes(16).toString('hex');
      const signature = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.${nonce}.${body}`)
        .digest('hex');
      return {
        data: Buffer.from(body),
        headers: {
          'Content-Type': 'application/json',
          'X-iHub-Timestamp': timestamp,
          'X-iHub-Nonce': nonce,
          'X-iHub-Signature': `sha256=${signature}`
        }
      };
    };
    const address = `/api/workflows/${WORKFLOW_ID}/webhooks/webhook`;
    const signed = call();
    const taken = await request.post(address, signed);
    expect(taken.status(), await taken.text()).toBe(202);
    const { executionId } = await taken.json();
    expect(taken.headers().location).toContain(executionId);
    const again = await request.post(address, signed);
    expect(again.status()).toBe(409);
    expect((await again.json()).details.executionId).toBe(executionId);
    await expect
      .poll(async () => (await (await request.get(taken.headers().location)).json()).status)
      .toBe('completed');

    // 4 · Admin → Workflows lists every trigger and pauses one.
    await d.step(4, 'See every trigger under Admin, Workflows, and pause one');
    await page.goto('/admin/workflows');
    const panel = page.getByTestId('workflow-triggers-panel');
    const scheduleRow = panel.getByRole('row').filter({ hasText: '30 6 * * *' });
    await expect(scheduleRow).toBeVisible({ timeout: 20_000 });
    await d.click(scheduleRow.getByRole('button', { name: t('admin.workflowTriggers.pause') }));
    await expect(page.getByTestId(`trigger-row-paused-${WORKFLOW_ID}/schedule`)).toBeVisible();
    await page
      .getByRole('heading', { name: t('admin.workflowTriggers.title') })
      .scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '06-admin-triggers',
      title: 'Every workflow that runs by itself',
      description:
        'Admin → Workflows lists each schedule and webhook, personal ones included: whom it runs as, its next run, its last outcome. A paused trigger starts nothing until you resume it.'
    });

    // 5 · The owner of a personal workflow gives it a schedule.
    await d.step(5, 'Give a personal workflow a schedule');
    await page.goto(`/workflows/mine/${encodeURIComponent(personalId)}`);
    await expect(section).toBeVisible({ timeout: 20_000 });
    await d.click(section.getByTestId('add-schedule-trigger'));
    const mine = section.getByTestId('trigger-schedule');
    await mine.getByLabel(t('workflows.triggers.howOften')).selectOption('weekly');
    await d.type(mine.getByLabel(t('workflows.triggers.time'), { exact: true }), '07:00');
    await d.click(saveBar().getByRole('button', { name: t('admin.ui.save') }));
    await expect(saveBar()).toHaveCount(0, { timeout: 20_000 });
    await mine.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '07-personal-schedule',
      title: 'A personal workflow on a schedule',
      description:
        'The owner of a personal workflow lets it run once a week. It runs as them, with their rights, and no more often than the administrator allows.'
    });
  }
});
