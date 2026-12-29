// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Another system reports a fault to a workflow's webhook. Its Agent step reads
 * the report and wants to create a ticket in a connected system: the run waits
 * and asks the person it acts for, and "Run it" creates the ticket once. Then
 * the admin lets this webhook change other systems without asking, and the next
 * report creates its ticket on its own.
 *
 * The ticket system is a test MCP server (`tests/config/e2e-mcp-app-stub.mjs`),
 * the model a script (`ticket-from-report`). The cleanup removes both and the
 * workflow, and switches the feature off.
 */

const WORKFLOW_ID = 'walkthrough-report-to-ticket';
const TICKETS = 'walkthrough-tickets';
const INSTALLED = '/api/admin/integrations/installed';
const REPORT = JSON.stringify({
  from: 'Kim Berger',
  text: 'The printer on the 3rd floor does not print. It says "Paper jam", but there is no paper.'
});

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Fault report to ticket', de: 'Störungsmeldung zu Ticket' },
  description: {
    en: 'Reads a fault report and creates a ticket for it.',
    de: 'Liest eine Störungsmeldung und legt ein Ticket dazu an.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { report: { type: 'data', label: { en: 'Report', de: 'Meldung' } } }
    },
    {
      id: 'ticket',
      kind: 'agent-step',
      title: { en: 'Create the ticket', de: 'Ticket anlegen' },
      model: 'e2e-stub-tools',
      tools: [TICKETS],
      variables: { report: 'input.report' },
      // The stub plays the script this names; a real model decides it itself.
      instructions: 'Create a ticket for {{report}}. e2e-script:ticket-from-report'
    }
  ],
  results: { answer: 'steps.ticket.output.text' },
  triggers: [{ id: 'webhook', type: 'webhook', enabled: true }]
};

/** One signed call of the webhook. @returns {Promise<string>} The run's id */
async function report(request, secret) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.${REPORT}`)
    .digest('hex');
  const taken = await request.post(`/api/workflows/${WORKFLOW_ID}/webhooks/webhook`, {
    data: Buffer.from(REPORT),
    headers: {
      'Content-Type': 'application/json',
      'X-iHub-Timestamp': timestamp,
      'X-iHub-Nonce': nonce,
      'X-iHub-Signature': `sha256=${signature}`
    }
  });
  expect(taken.status(), await taken.text()).toBe(202);
  return (await taken.json()).executionId;
}

defineWalkthrough({
  name: 'workflow-agent-approval',
  title: 'An Agent step asks before it creates a ticket, or does it without asking',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await request.delete(`${INSTALLED}/${TICKETS}`);
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const features = await request.put('/api/admin/features', { data: { workflows: true } });
    expect(features.ok(), 'switch on workflows').toBe(true);

    // The ticket system, on the port of the test MCP server.
    const list = await (await request.get(INSTALLED)).json();
    const diagrams = (list.items || list.installed || list).find(({ id }) => id === 'e2e-diagrams');
    const url = new URL(diagrams.values.url);
    url.pathname = '/mcp-tickets';
    const installed = await request.post(INSTALLED, {
      data: {
        id: TICKETS,
        definition: 'com.intrafind/mcp-server',
        enabled: true,
        label: { en: 'Tickets', de: 'Tickets' },
        values: { transport: 'streamableHttp', url: url.href },
        auth: { mode: 'none' }
      }
    });
    expect(installed.ok(), `install: ${await installed.text()}`).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const saved = await request.post('/api/workflows', { data: WORKFLOW });
    expect(saved.status(), `save: ${await saved.text()}`).toBe(201);
    const made = await request.post(
      `/api/admin/workflows/${WORKFLOW_ID}/triggers/webhook/_new-secret`
    );
    expect(made.ok(), `secret: ${await made.text()}`).toBe(true);
    const { secret } = await made.json();

    const badge = state =>
      page
        .locator('header')
        .getByTestId('run-state-badge')
        .filter({ hasText: t(`runState.${state}`) })
        .first();

    // 1 · A report comes in; the run asks before it creates the ticket.
    await d.step(1, 'A report comes in, and the run asks you');
    await page.goto(`/workflows/runs/${await report(request, secret)}`);
    const card = page.getByTestId('checkpoint-card');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(badge('waiting')).toBeVisible();
    await expect(card.getByText(/Printer on the 3rd floor/)).toBeVisible();
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-asks',
      title: 'The run asks before it creates the ticket',
      description:
        'Another system sent a report. The Agent step wants to create a ticket, so the run waits and shows the person it acts for what it would send. Nothing was created yet.'
    });

    // 2 · "Run it" makes this call once, and the step goes on.
    await d.step(2, 'Run it');
    await d.click(card.getByRole('button', { name: 'Run it', exact: true }));
    await expect(badge('done')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('run-result').getByText(/SUP-1042/)).toBeVisible();
    await d.pause();
    await d.shot(
      {
        slug: '02-done',
        title: 'The ticket is created',
        description: 'After your click the step made exactly this call and finished its answer.'
      },
      { fullPage: true }
    );

    // 3 · The admin lets this webhook change other systems without asking.
    await d.step(3, 'Let the workflow do this without you');
    await page.goto(`/admin/workflows/${WORKFLOW_ID}/edit`);
    const box = page.getByTestId('trigger-without-asking-webhook');
    await expect(box).not.toBeChecked({ timeout: 20_000 });
    await d.click(box);
    await expect(box).toBeChecked();
    await box.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-without-asking',
      title: 'Change other systems without asking',
      description:
        'Each schedule, webhook and mailbox has this setting, off by default. With it, the runs it starts create and change things on their own. Deleting still asks.'
    });
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save') }));
    await expect(saveBar).toHaveCount(0, { timeout: 20_000 });

    // 4 · The next report creates its ticket on its own.
    await d.step(4, 'The next report creates its ticket on its own');
    await page.goto(`/workflows/runs/${await report(request, secret)}`);
    await expect(badge('done')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('run-result').getByText(/SUP-1042/)).toBeVisible();
    await expect(page.getByTestId('checkpoint-card')).toHaveCount(0);
    await d.pause();
  }
});
