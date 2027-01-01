// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin limits how long a run of a workflow may take. A run that takes
 * longer stops at the step it was in, says why, and can go on from there. The
 * assistant is the e2e model stub; `e2e-slow` makes it answer after 5 seconds.
 */

const WORKFLOW_ID = 'walkthrough-time-limit';
const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Check the contracts', de: 'Verträge prüfen' },
  description: { en: 'Two steps that take a while.', de: 'Zwei Schritte, die etwas dauern.' },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  config: { maxExecutionTime: 2000 },
  steps: [
    { id: 'start', kind: 'start' },
    {
      id: 'read',
      kind: 'agent-step',
      title: { en: 'Read the contracts', de: 'Verträge lesen' },
      instructions: 'Read the contracts, please e2e-slow now.',
      after: ['start']
    },
    {
      id: 'list',
      kind: 'agent-step',
      title: { en: 'List the risks', de: 'Risiken auflisten' },
      instructions: 'List the risks.',
      after: ['read']
    }
  ],
  results: {}
};

defineWalkthrough({
  name: 'workflow-time-limit',
  title: 'Limit how long a run may take',
  looks: ['de'],
  cleanup: async ({ request }) => {
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const features = await request.put('/api/admin/features', { data: { workflows: true } });
    expect(features.ok(), 'switch on workflows').toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const saved = await request.post('/api/workflows', { data: WORKFLOW });
    expect(saved.status(), await saved.text()).toBe(201);

    // 1 · The limit in the settings of the workflow.
    await d.step(1, 'Set the time limit');
    await page.goto(`/admin/workflows/${WORKFLOW_ID}`);
    const limit = page.locator('#maxExecutionTime');
    await expect(limit).toHaveValue('2', { timeout: 20_000 });
    await limit.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(limit);
    await d.pause();
    await d.shot({
      slug: '01-limit',
      title: 'The time limit of a run',
      description:
        'The field is empty by default: a run has no limit then. The text below says what counts.'
    });

    // 2 · A run that takes longer.
    const started = await request.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
      data: { initialData: {} }
    });
    expect(started.ok(), 'start the run').toBe(true);
    const { executionId } = await started.json();
    await expect
      .poll(
        async () =>
          (await (await request.get(`/api/workflows/executions/${executionId}`)).json()).status,
        { timeout: 20_000 }
      )
      .toBe('failed');
    await d.step(2, 'See why the run stopped');
    await page.goto(`/workflows/runs/${executionId}`);
    await expect(page.getByText(t('workflows.failure.runTooLong'))).toBeVisible();
    await expect(
      page.getByRole('button', { name: t('workflows.failure.resume'), exact: true })
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-stopped',
      title: 'A run that took too long',
      description:
        'The page says that the run took longer than allowed, and marks the step it was in. Resume from this step goes on there.'
    });
  }
});
