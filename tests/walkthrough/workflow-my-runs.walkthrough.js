// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * My runs puts what needs you on top and lists your other runs as rows,
 * grouped by the day they started. Each row names the workflow and the value
 * it was started with; the whole row opens the run, and its menu downloads the
 * result, archives the run or deletes it.
 *
 * Three runs of one workflow start before the journey, without a model: two
 * are answered at once and finish, one waits for its question. The cleanup
 * deletes the workflow and switches the feature back off.
 */

const WORKFLOW_ID = 'walkthrough-tenant-check';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Tenant check', de: 'Mieterprüfung' },
  description: {
    en: 'Asks whether a tenant is cleared and writes a note.',
    de: 'Fragt, ob ein Mieter geprüft ist, und schreibt eine Notiz.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { tenant: { type: 'text', required: true, label: { en: 'Tenant', de: 'Mieter' } } }
    },
    {
      id: 'confirm',
      kind: 'ask-person',
      title: { en: 'Cleared?', de: 'Geprüft?' },
      question: 'Is "{{tenant}}" cleared?',
      variables: { tenant: { ref: 'input.tenant' } },
      answer: 'choice',
      options: [
        { value: 'yes', label: { en: 'Cleared', de: 'Geprüft' } },
        { value: 'no', label: { en: 'Not yet', de: 'Noch nicht' } }
      ]
    },
    {
      id: 'note',
      kind: 'write-result',
      title: { en: 'Write the note', de: 'Notiz schreiben' },
      name: 'tenant.md',
      template: '{{tenant}}',
      variables: { tenant: 'input.tenant' }
    }
  ],
  results: { note: 'steps.note.output.artifact.text' }
};

let switchedOn = false;

/** Start a run and wait until it asks its question. */
async function startRun(request, tenant) {
  const started = await request.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
    data: { initialData: { tenant } }
  });
  expect(started.ok(), `start: ${await started.text()}`).toBe(true);
  const { executionId } = await started.json();
  await expect
    .poll(
      async () =>
        (await (await request.get(`/api/workflows/executions/${executionId}`)).json()).status,
      { timeout: 30_000 }
    )
    .toBe('paused');
  return executionId;
}

/** Answer the open question of a run. */
async function answer(request, executionId) {
  const interactions = await (await request.get(`/api/runs/${executionId}/interactions`)).json();
  const open = (interactions.items || []).find(item => item.status === 'pending');
  expect(open, 'an open question').toBeTruthy();
  const answered = await request.post(
    `/api/runs/${executionId}/interactions/${open.interactionId || open.id}/answer`,
    { data: { value: 'yes' } }
  );
  expect(answered.ok(), `answer: ${await answered.text()}`).toBe(true);
  await expect
    .poll(
      async () =>
        (await (await request.get(`/api/workflows/executions/${executionId}`)).json()).status,
      { timeout: 30_000 }
    )
    .toBe('completed');
}

defineWalkthrough({
  name: 'workflow-my-runs',
  title: 'See what needs you on top of your runs, and find a run by its day',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    if (switchedOn) await request.put('/api/admin/features', { data: { workflows: false } });
    switchedOn = false;
  },
  journey: async ({ page, d, t, look }) => {
    const de = look.language === 'de';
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
    expect(saved.status(), `save: ${await saved.text()}`).toBe(201);

    for (const tenant of ['Müller GmbH', 'Schmidt AG']) {
      await answer(request, await startRun(request, tenant));
    }
    await startRun(request, 'Weber KG');

    // 1 · My runs: what needs you on top, then the runs of today.
    await d.step(1, 'Open My runs');
    await page.goto('/workflows/runs');
    const needsYou = page.getByTestId('my-runs-needs-you');
    await expect(needsYou).toBeVisible({ timeout: 20_000 });
    const label = de ? 'Mieter' : 'Tenant';
    await expect(page.getByText(`${label}: Müller GmbH`).first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-my-runs',
      title: 'What needs you, then your runs by day',
      description:
        'The run that waits for your answer is on top. Below, your runs are grouped by day, each named by its workflow and the value it was started with.'
    });

    // 2 · The menu of a run.
    await d.step(2, 'Open the menu of a run');
    const row = page
      .getByTestId('my-run-row')
      .filter({ hasText: `${label}: Müller GmbH` })
      .first();
    await d.click(row.getByTestId('my-run-menu'));
    await expect(
      page.getByRole('menuitem', { name: t('workflows.myRuns.download') })
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-run-menu',
      title: 'Download, archive or delete',
      description: 'The menu of a run downloads its result, archives the run or deletes it.'
    });
    await page.keyboard.press('Escape');
  }
});
