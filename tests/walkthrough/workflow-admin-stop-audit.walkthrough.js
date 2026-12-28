// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough, signInByApi } from './kit.js';

/**
 * An administrator cancels the workflow run of another person under
 * Admin → Workflows → Executions, and Admin → Audit Log says so.
 *
 * Before the journey a user starts a workflow that waits for an answer, so no
 * model is needed. The cleanup deletes the user and the workflow and switches
 * the feature back off.
 */

const WORKFLOW = {
  id: 'walkthrough-travel-request',
  name: { en: 'Travel request', de: 'Reiseantrag' },
  description: { en: 'Asks before it goes on.', de: 'Fragt nach, bevor es weitergeht.' },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: {} },
    {
      id: 'confirm',
      kind: 'ask-person',
      title: { en: 'Confirm the trip', de: 'Reise bestätigen' },
      question: 'Book this trip?',
      answer: 'choice',
      options: [
        { value: 'yes', label: { en: 'Yes', de: 'Ja' } },
        { value: 'no', label: { en: 'No', de: 'Nein' } }
      ]
    }
  ],
  results: { answer: 'steps.confirm.output' }
};

/** Who starts the run. */
const PERSON = Object.freeze({
  username: 'walkthrough-tom',
  // A throwaway account of this run: a new password each time.
  password: randomUUID(),
  name: 'Tom Traveller'
});

let switchedOn = false;

async function personId(request) {
  const { users } = await (await request.get('/api/admin/auth/users')).json();
  return Object.values(users).find(user => user.username === PERSON.username)?.id || null;
}

async function removePerson(request) {
  const id = await personId(request);
  if (id) await request.delete(`/api/admin/auth/users/${id}`);
}

defineWalkthrough({
  name: 'workflow-admin-stop-audit',
  title: 'Cancel another person’s workflow run and find it in the audit log',
  looks: ['de'],
  cleanup: async ({ request }) => {
    // The context's request carries the cookie of whoever signed in last.
    await signInByApi({ request }, ADMIN);
    await removePerson(request);
    await request.delete(`/api/workflows/${WORKFLOW.id}`);
    if (switchedOn) await request.put('/api/admin/features', { data: { workflows: false } });
    switchedOn = false;
  },
  journey: async ({ page, d, t }) => {
    const { request } = page.context();
    const features = await (await request.get('/api/admin/features')).json();
    switchedOn = !features.features?.find(feature => feature.id === 'workflows')?.enabled;
    await request.put('/api/admin/features', { data: { workflows: true } });
    await request.delete(`/api/workflows/${WORKFLOW.id}`);
    const saved = await request.post('/api/workflows', { data: WORKFLOW });
    expect(saved.status(), `save the workflow: ${await saved.text()}`).toBe(201);
    await removePerson(request);
    const created = await request.post('/api/admin/auth/users', {
      data: { ...PERSON, internalGroups: ['users'] }
    });
    expect(created.ok(), `create the user: ${await created.text()}`).toBe(true);

    await signInByApi(page.context(), PERSON);
    const notice = await request.get('/api/disclaimer/acknowledgements/me');
    const { version, acknowledged } = notice.ok() ? await notice.json() : {};
    if (version && !acknowledged) {
      await request.post('/api/disclaimer/acknowledgements/me', { data: { version } });
    }
    const started = await request.post(`/api/workflows/${WORKFLOW.id}/execute`, {
      data: { initialData: {} }
    });
    expect(started.ok(), `start the run: ${await started.text()}`).toBe(true);
    const { executionId } = await started.json();
    await signInByApi(page.context(), ADMIN);

    // 1 · The run of the other person.
    await d.step(1, 'Open the runs of all people');
    await page.goto('/admin/workflows/executions');
    const row = page.getByRole('row').filter({ hasText: /Travel request|Reiseantrag/ });
    const cancel = row.first().getByRole('button', { name: t('admin.workflowExecutions.cancel') });
    await expect(cancel).toBeVisible({ timeout: 20_000 });
    await d.click(cancel);
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-cancel',
      title: 'Cancel the run of another person',
      description: 'An admin cancels a run that waits for its owner’s answer.'
    });
    await d.click(dialog.getByRole('button').last());
    await expect(dialog).toBeHidden();

    // 2 · The audit log says so.
    await d.step(2, 'Find it in the audit log');
    await expect
      .poll(async () => {
        const found = await request.get('/api/admin/audit-log?resource=run');
        return JSON.stringify(await found.json()).includes(executionId);
      })
      .toBe(true);
    await page.goto('/admin/audit-log');
    const entry = page.getByText('Admin stopped a run that is not their own').first();
    await expect(entry).toBeVisible({ timeout: 20_000 });
    await d.point(entry);
    await d.pause();
    await d.shot({
      slug: '02-audit-log',
      title: 'The entry in the audit log',
      description: 'It names the admin, the run and whom the run belongs to.'
    });
  }
});
