// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A version 2 workflow run on the new engine (#3788): its execution page
 * lists the steps of the version the run started with, with the status of
 * each and the short form of that version. An admin who edits the workflow
 * changes new runs only: a run that is started again after the edit still
 * runs, and fails, on its own version. The last step, Check, does not run in
 * this release, so the run fails there.
 *
 * The workflow is saved and started through the API: the editor for version 2
 * workflows comes in a later pull request. The cleanup deletes the workflow
 * and switches the feature back off.
 */

const WORKFLOW_ID = 'walkthrough-brief-v2';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Short brief', de: 'Kurzbericht' },
  description: { en: 'Writes a short brief, then checks it' },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
    {
      id: 'report',
      kind: 'write-result',
      title: { en: 'Write the brief', de: 'Kurzbericht schreiben' },
      name: 'brief.md',
      template: '# {{topic}}',
      variables: { topic: 'input.topic' }
    },
    {
      id: 'review',
      kind: 'check',
      target: 'steps.report.output.artifact.text',
      // The marker makes the test model answer the grading with no grading,
      // so Check fails as this journey shows.
      criteria: ['Names the topic e2e-check-unshaped']
    }
  ]
};

/** Confirm the AI-use notice for the signed-in admin, as the start dialog would. */
async function acknowledgeAiUse(request) {
  const read = await request.get('/api/eu-ai-act/acknowledgements/me');
  if (!read.ok()) return;
  const { enabled, acknowledged, requiredVersion, textHash } = await read.json();
  if (!enabled || acknowledged) return;
  await request.post('/api/eu-ai-act/acknowledgements/me', {
    data: { version: requiredVersion, textHash }
  });
}

defineWalkthrough({
  name: 'workflow-run-steps',
  title: 'The steps of a version 2 workflow run',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (await request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    expect((await request.post('/api/workflows', { data: WORKFLOW })).status(), 'save').toBe(201);
    await acknowledgeAiUse(request);
    const started = await request.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
      data: { initialData: { topic: 'Rivers of Europe' } }
    });
    expect(started.ok(), 'start the run').toBe(true);
    const { executionId } = await started.json();

    // 1 · The run's page: the steps of its version, two done, one that cannot run yet.
    await page.goto(`/workflows/runs/${executionId}`);
    const plan = page.getByRole('region', { name: t('workflows.plan.title') });
    await expect(plan).toBeVisible();
    await expect(plan.getByText(t('workflows.plan.status.failed'))).toBeVisible();
    await d.step(1, 'The run lists its steps and the version it started with');
    await d.point(plan);
    await d.pause();
    await d.shot({
      slug: '01-steps',
      title: 'The steps of the run',
      description:
        'Under Steps the page lists the steps of the version the run started with: Start and Write the brief are done; Check cannot run in this release, so the run failed there. Version shows the first characters of that version.'
    });

    // 2 · An admin edits the workflow; the run is started again and keeps its version.
    const edited = {
      ...WORKFLOW,
      steps: WORKFLOW.steps.slice(0, 2).map(step => ({ ...step }))
    };
    edited.steps[1].template = 'Edited: {{topic}}';
    expect(
      (await request.put(`/api/workflows/${WORKFLOW_ID}`, { data: edited })).ok(),
      'edit'
    ).toBe(true);
    const version = await plan.getByText(/^Version /).textContent();
    await d.step(2, 'After an edit, starting the run again keeps its version');
    const restartButton = page.getByRole('button', { name: t('workflows.resume') });
    if (await restartButton.isVisible()) {
      await d.click(restartButton);
    } else {
      await request.post(`/api/workflows/executions/${executionId}/_restart`);
      await page.reload();
    }
    // The restarted run fails at once; the page shows it once it is read again.
    await expect
      .poll(async () => {
        const read = await request.get(`/api/workflows/executions/${executionId}`);
        return (await read.json()).status;
      })
      .toBe('failed');
    await page.reload();
    await expect(plan.getByText(t('workflows.plan.status.failed'))).toBeVisible();
    await expect(plan.getByText(/^Version /)).toHaveText(version);
    await d.pause();
    await d.shot({
      slug: '02-same-version',
      title: 'Started again on its own version',
      description:
        'The admin removed Check and changed the template. The run started again on the version it began with: the same three steps, the same version, and it fails at Check again. New runs use the edited workflow.'
    });
  }
});
