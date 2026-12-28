// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An administrator sees how each workflow is doing and finds the runs that
 * went wrong: Admin → Workflows shows, per workflow, its runs in the last 30
 * days, how many failed, the median time and what went wrong last; the number
 * of runs opens Admin → Runs with only that workflow's runs, where "Only runs
 * that failed or are stuck" narrows the list and the details say what went
 * wrong in plain words.
 *
 * Two workflows run before the journey, without a model: one writes a note and
 * finishes, the other looks for documents in iFinder, which the test server
 * does not have, and fails. The cleanup deletes both workflows and switches the
 * feature back off.
 */

const NOTES_ID = 'walkthrough-weekly-notes';
const CHECK_ID = 'walkthrough-lease-check';

const NOTES = {
  id: NOTES_ID,
  name: { en: 'Weekly notes', de: 'Wochennotizen' },
  description: { en: 'Writes a short note.', de: 'Schreibt eine kurze Notiz.' },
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
      title: { en: 'Write the note', de: 'Notiz schreiben' },
      name: 'note.md',
      template: '# {{topic}}',
      variables: { topic: 'input.topic' }
    }
  ],
  results: { note: 'steps.note.output.artifact.text' }
};

const CHECK = {
  id: CHECK_ID,
  name: { en: 'Lease check', de: 'Mietvertragsprüfung' },
  description: {
    en: 'Finds the leases in iFinder and lists them.',
    de: 'Findet die Mietverträge in iFinder und listet sie.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: {} },
    {
      id: 'find',
      kind: 'find-documents',
      title: { en: 'Find the leases', de: 'Mietverträge finden' },
      source: 'ifinder',
      queries: ['lease'],
      limit: 50
    },
    {
      id: 'list',
      kind: 'write-result',
      title: { en: 'Write the list', de: 'Liste schreiben' },
      name: 'leases.md',
      template: '# Leases'
    }
  ],
  results: { list: 'steps.list.output.artifact.text' }
};

let switchedOn = false;

/** Start a run of a workflow as the signed-in administrator. */
async function run(request, workflowId, initialData) {
  const started = await request.post(`/api/workflows/${workflowId}/execute`, {
    data: { initialData }
  });
  expect(started.ok(), `start ${workflowId}: ${await started.text()}`).toBe(true);
}

defineWalkthrough({
  name: 'workflow-admin-run-health',
  title: 'See how each workflow is doing and find the runs that failed',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${NOTES_ID}`);
    if (removed.status() === 401) return;
    await request.delete(`/api/workflows/${CHECK_ID}`);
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

    for (const workflow of [NOTES, CHECK]) {
      await request.delete(`/api/workflows/${workflow.id}`);
      const saved = await request.post('/api/workflows', { data: workflow });
      expect(saved.status(), `save ${workflow.id}: ${await saved.text()}`).toBe(201);
    }
    // Three notes that finish, two checks that fail. Runs of an earlier look stay listed.
    const healthOf = async () => {
      const health = await (await request.get('/api/admin/workflow-health')).json();
      const of = id => health.items.find(item => item.workflowId === id) || {};
      return { notes: of(NOTES_ID).runs || 0, failed: of(CHECK_ID).failed || 0 };
    };
    const before = await healthOf();
    for (const topic of ['Budget', 'Hiring', 'Offices']) await run(request, NOTES_ID, { topic });
    for (let i = 0; i < 2; i += 1) await run(request, CHECK_ID, {});
    const expected = { notes: before.notes + 3, failed: before.failed + 2 };
    await expect.poll(healthOf, { timeout: 60_000 }).toEqual(expected);

    // 1 · Admin → Workflows: how each workflow did in the last 30 days.
    await page.goto('/admin/workflows');
    const search = page.getByPlaceholder(t('admin.workflows.searchPlaceholder'));
    await expect(search).toBeVisible({ timeout: 20_000 });
    await d.step(1, 'Open Admin → Workflows');
    // Four numbers for all workflows together.
    await expect(page.getByTestId('workflow-use-workflows')).toBeVisible();
    await expect(page.getByTestId('workflow-use-finished')).toContainText('%');
    await d.pause();
    await d.shot({
      slug: '00-workflow-use',
      title: 'Whether workflows are used',
      description:
        'Above the list: the workflows that ran in the last 30 days, the people who ran one, the share of runs that finished and how long runs waited for an answer.'
    });
    // On a phone the list keeps the name and the menu; the column below is for wider screens.
    if (look.id === 'phone') return;
    await d.type(search, 'walkthrough');
    const checkHealth = page.getByTestId(`workflow-health-${CHECK_ID}`);
    await expect(checkHealth).toContainText(
      t('admin.workflows.health.failed', { count: expected.failed, percent: 100 })
    );
    await expect(page.getByTestId(`workflow-health-${NOTES_ID}`)).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-workflow-health',
      title: 'How each workflow is doing',
      description:
        'The "Last 30 days" column shows the runs of each workflow, how many failed, the median time and what went wrong last.'
    });

    // 2 · The number of runs opens the runs of that workflow.
    await d.step(2, 'Open the runs of the workflow');
    await d.click(checkHealth.getByRole('link'));
    await expect(page).toHaveURL(/\/admin\/runs\?kind=workflow&workflow=walkthrough-lease-check/);
    await expect(page.getByTestId('runs-filter-workflow')).toBeVisible();
    const rows = page.getByRole('row');
    // Every run of this workflow failed: a header row and one row per run.
    await expect(rows).toHaveCount(expected.failed + 1, { timeout: 20_000 });
    await d.pause();
    await d.shot({
      slug: '02-workflow-runs',
      title: 'The runs of one workflow',
      description:
        'Admin → Runs lists workflow runs with the kind "Workflow", filtered to the runs of this workflow.'
    });

    // 3 · Only what failed or is stuck.
    await d.step(3, 'Only runs that failed or are stuck');
    await d.click(page.getByTestId('runs-filter-failed-or-stuck'));
    await expect(page.getByTestId('runs-filter-failed-or-stuck')).toBeChecked();
    await expect(rows).toHaveCount(expected.failed + 1);
    await d.pause();
    await d.shot({
      slug: '03-failed-or-stuck',
      title: 'Failed or stuck',
      description: 'The filter keeps the runs that failed, need attention or show no progress.'
    });

    // 4 · The details say what went wrong.
    await d.step(4, 'Show the details of a failed run');
    await d.click(rows.nth(1).getByRole('button', { name: t('admin.runs.details.open') }));
    const drawer = page.getByTestId('run-detail-drawer');
    await expect(drawer.getByTestId('run-detail-failure')).toBeVisible();
    await expect(drawer.getByTestId('run-detail-workflow')).toContainText(
      de ? CHECK.name.de : CHECK.name.en
    );
    await d.pause();
    await d.shot({
      slug: '04-what-went-wrong',
      title: 'What went wrong',
      description:
        'The details of a workflow run name its workflow and what went wrong, in plain words, never what was written.'
    });
  }
});
