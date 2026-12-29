// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A workflow run whose server stopped during a step that may have changed
 * something: the run's page asks its owner what to do. For a workflow the
 * second choice continues the run from that step; it does not start it anew.
 *
 * The workflow is saved through the admin API and calls no model. A server
 * stop cannot be caused here: the run's state and its card come from stubbed
 * answers (`GET /api/workflows/executions/{id}`, `GET /api/runs/{id}`), and
 * the choice is answered by a stub too, so the run does not really go on. The cleanup deletes the workflow.
 */

const WORKFLOW_ID = 'walkthrough-continue-run';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Weekly report', de: 'Wochenbericht' },
  description: { en: 'Writes the weekly report.', de: 'Schreibt den Wochenbericht.' },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: {} },
    {
      id: 'report',
      kind: 'write-result',
      title: { en: 'Write the report', de: 'Bericht schreiben' },
      name: 'report.md',
      template: 'Report'
    }
  ]
};

const ACTION = { en: 'Send the report', de: 'Bericht senden' };

/** The card the server sends for the stopped step (`services/run/needsAttention.js`). */
function cardOf(language, at) {
  const action = ACTION[language];
  return {
    kind: 'unknown_outcome',
    code: 'UNKNOWN_OUTCOME',
    callId: 'step:send:1',
    toolId: 'send',
    labelKey: 'needsAttention.reasons.UNKNOWN_OUTCOME',
    params: { action },
    continuesRun: true,
    inFlight: { toolTitle: action, target: 'Company Mail', at, args: { to: 'team@example.com' } },
    expectedAction: {
      labelKey: 'needsAttention.unknownOutcome.expectedContinue',
      params: { target: 'Company Mail' }
    },
    actions: [
      { id: 'leaveAsIs', labelKey: 'needsAttention.actions.leaveAsIs', text: 'Leave as is' },
      {
        id: 'runAgain',
        labelKey: 'needsAttention.actions.continueRun',
        text: 'Continue the run…',
        confirm: true
      }
    ]
  };
}

defineWalkthrough({
  name: 'workflow-continue-run',
  title: 'Continue a workflow run that stopped',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (await request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    expect((await request.post('/api/workflows', { data: WORKFLOW })).status(), 'save').toBe(201);
    const started = await request.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
      data: { initialData: {} }
    });
    expect(started.ok(), 'start the run').toBe(true);
    const executionId = (await started.json()).executionId;
    expect(executionId).toBeTruthy();

    // The run as the server shows it after the stop.
    const at = new Date(Date.now() - 12 * 60_000).toISOString();
    await page.route(`**/api/workflows/executions/${executionId}`, async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const state = await response.json();
      await route.fulfill({
        response,
        json: { ...state, status: 'failed', needsAttention: true }
      });
    });
    await page.route(`**/api/runs/${executionId}`, route =>
      route.fulfill({ json: { runId: executionId, attention: [cardOf(look.language, at)] } })
    );
    const chosen = [];
    await page.route(`**/api/runs/${executionId}/_run-again`, route => {
      chosen.push(route.request().postDataJSON());
      return route.fulfill({
        status: 202,
        headers: { Location: `/api/runs/${executionId}` },
        body: ''
      });
    });

    // 1 · The card offers to continue the run.
    await page.goto(`/workflows/runs/${executionId}`);
    const button = page.getByTestId('needs-attention-runAgain');
    await expect(button).toHaveText(t('needsAttention.actions.continueRun'));
    await d.step(1, 'The run stopped during a step');
    await button.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-card',
      title: 'The run asks what to do',
      description:
        'The server stopped while the step was running, so it is not known whether it took effect. Leave as is ends the run; Continue the run runs the step once more and goes on from there.'
    });

    // 2 · The confirmation says the run goes on, not that it starts again.
    await d.click(button);
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(
      t('needsAttention.continueRun.title', { action: ACTION[look.language] })
    );
    await d.step(2, 'Confirm');
    await d.pause();
    await d.shot({
      slug: '02-confirm',
      title: 'Continue, not restart',
      description:
        'The confirmation names the step and says that the steps before it stay as they are.'
    });

    // The choice continues this run at the stopped step (the page then follows the run).
    await d.click(dialog.getByRole('button', { name: t('needsAttention.continueRun.confirm') }));
    await expect.poll(() => chosen).toEqual([{ callId: 'step:send:1' }]);
  }
});
