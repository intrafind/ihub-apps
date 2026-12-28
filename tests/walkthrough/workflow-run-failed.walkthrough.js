// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A run of a workflow failed: its page names the step, says why in plain words
 * and offers to go on from that step or to run again with the same inputs. The
 * message of the server is one click away. In Admin → Runs the details name the
 * step, the error code and the request ID, never what the run read. The second
 * step calls the stand-in model, which refuses a task that contains `e2e-fail`.
 * The cleanup deletes the workflow and switches the feature back off.
 */

const WORKFLOW_ID = 'walkthrough-lease-summary';
const STEP = { en: 'Summarize the leases', de: 'Mietverträge zusammenfassen' };

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Lease summary', de: 'Mietvertragsübersicht' },
  description: { en: 'Sums up the leases.', de: 'Fasst die Mietverträge zusammen.' },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { topic: { type: 'text', required: true, label: { en: 'Topic', de: 'Thema' } } }
    },
    {
      id: 'note',
      kind: 'write-result',
      title: { en: 'Write the heading', de: 'Überschrift schreiben' },
      name: 'heading.md',
      template: '# {{topic}}',
      variables: { topic: 'input.topic' }
    },
    {
      id: 'summary',
      kind: 'agent-step',
      title: STEP,
      instructions: 'Sum up the leases. e2e-fail'
    }
  ],
  results: { text: 'steps.summary.output.text' }
};

let switchedOn = false;

defineWalkthrough({
  name: 'workflow-run-failed',
  title: 'A run of a workflow failed: see where, why and what to do',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    if (switchedOn) await request.put('/api/admin/features', { data: { workflows: false } });
    switchedOn = false;
  },
  journey: async ({ page, d, t, look }) => {
    const language = look.language === 'de' ? 'de' : 'en';
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const features = await (await request.get('/api/admin/features')).json();
    switchedOn = !features.features?.find(feature => feature.id === 'workflows')?.enabled;
    expect(
      (await request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const saved = await request.post('/api/workflows', { data: WORKFLOW });
    expect(saved.status(), await saved.text()).toBe(201);
    const started = await request.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
      data: { initialData: { topic: 'Offices' }, options: { language } }
    });
    expect(started.ok(), await started.text()).toBe(true);
    const { executionId } = await started.json();

    // 1 · The page of the run names the step and says why.
    await page.goto(`/workflows/runs/${executionId}`);
    const failed = page.getByTestId('run-failed');
    await expect(failed).toBeVisible({ timeout: 60_000 });
    await d.step(1, 'The page names the step that failed');
    await expect(failed.getByRole('heading')).toContainText(STEP[language]);
    await expect(failed.getByTestId('run-failed-reason')).not.toBeEmpty();
    await expect(failed.getByRole('button', { name: t('workflows.failure.resume') })).toBeVisible();
    await d.point(failed);
    await d.pause();
    await d.shot({
      slug: '01-failed-step',
      title: 'The step that failed, and why',
      description:
        'The card names the step, says in plain words what happened and offers to go on from this step or to run again with the same inputs.'
    });

    // 2 · The message of the server, for the person who helps.
    await d.step(2, 'Open the message from the server');
    await d.click(failed.getByText(t('workflows.failure.details')));
    await d.pause();
    await d.shot({
      slug: '02-server-message',
      title: 'The message from the server',
      description: 'The technical message and the error code are one click away.'
    });

    // 3 · A new run with the same inputs.
    await d.step(3, 'Run again with the same inputs');
    await d.click(failed.getByRole('button', { name: t('workflows.failure.runAgain') }));
    await expect(page).not.toHaveURL(new RegExp(executionId));
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);
    await expect(failed).toBeVisible({ timeout: 60_000 });
    const again = page.url().split('/').pop();
    const run = await (await request.get(`/api/workflows/executions/${again}`)).json();
    expect(run.data.topic, 'the new run has the same input').toBe('Offices');

    // 4 · Admin → Runs: where the run stopped and what to look up in the log.
    await page.goto(`/admin/runs?kind=workflow&workflow=${WORKFLOW_ID}`);
    await d.step(4, 'Admin → Runs names the step, the code and the request');
    await d.click(
      page
        .getByRole('button', { name: t('admin.runs.details.open') })
        .filter({ visible: true })
        .first()
    );
    const drawer = page.getByTestId('run-detail-drawer');
    await expect(drawer.getByTestId('run-detail-failed-step')).toContainText(STEP[language]);
    await expect(drawer.getByTestId('run-detail-error-code')).toBeVisible();
    await expect(drawer.getByTestId('run-detail-request-id')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-admin-details',
      title: 'What an administrator sees',
      description:
        'The details of the run name the failed step, the error code and the request ID to search the server log for. Nothing the run read or wrote is shown.'
    });
  }
});
