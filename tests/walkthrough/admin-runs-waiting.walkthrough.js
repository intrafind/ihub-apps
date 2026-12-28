// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough, signInByApi } from './kit.js';

/**
 * Admin → Runs → Waiting for an answer: an administrator sees which workflow runs wait for a
 * person and who can answer, and answers one in place of its group.
 *
 * Before the journey a user starts two workflows, without a model: one asks the user, the other
 * a group. The cleanup deletes the user and the workflows and switches the feature back off.
 */

/** A workflow with one question. */
const asking = ({ id, name, step, question, approvers }) => ({
  id,
  name,
  description: name,
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: {} },
    {
      id: 'confirm',
      kind: 'ask-person',
      title: step,
      question,
      answer: 'choice',
      options: [
        { value: 'yes', label: { en: 'Yes', de: 'Ja' } },
        { value: 'no', label: { en: 'No', de: 'Nein' } }
      ],
      ...(approvers ? { approvers } : {})
    }
  ],
  results: { answer: 'steps.confirm.output' }
});

const TRIP = asking({
  id: 'walkthrough-trip',
  name: { en: 'Travel request', de: 'Reiseantrag' },
  step: { en: 'Confirm the dates', de: 'Termine bestätigen' },
  question: 'Are these dates final?'
});
const OFFER = asking({
  id: 'walkthrough-offer',
  name: { en: 'Send an offer', de: 'Angebot senden' },
  step: { en: 'Approve the offer', de: 'Angebot freigeben' },
  question: 'May the offer go to ACME?',
  approvers: ['users']
});

/** Who starts the runs. */
const PERSON = Object.freeze({
  username: 'walkthrough-lena',
  // A throwaway account of this run: a new password each time.
  password: randomUUID(),
  name: 'Lena Larsen'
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
  name: 'admin-runs-waiting',
  title: 'See which runs wait for an answer, and answer for a group',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    // The context's request carries the cookie of whoever signed in last.
    await signInByApi({ request }, ADMIN);
    await removePerson(request);
    for (const { id } of [TRIP, OFFER]) await request.delete(`/api/workflows/${id}`);
    if (switchedOn) await request.put('/api/admin/features', { data: { workflows: false } });
    switchedOn = false;
  },
  journey: async ({ page, d, t, look }) => {
    const language = look.language === 'de' ? 'de' : 'en';
    const { request } = page.context();
    const features = await (await request.get('/api/admin/features')).json();
    switchedOn = !features.features?.find(feature => feature.id === 'workflows')?.enabled;
    await request.put('/api/admin/features', { data: { workflows: true } });
    // Questions of an earlier look would still wait: their runs are stopped first.
    const waiting = async () =>
      (await (await request.get('/api/admin/pending-interactions')).json()).items;
    for (const row of await waiting()) {
      await request.post(`/api/admin/runs/${row.runId}/_cancel`);
    }
    for (const workflow of [TRIP, OFFER]) {
      await request.delete(`/api/workflows/${workflow.id}`);
      const saved = await request.post('/api/workflows', { data: workflow });
      expect(saved.status(), `save ${workflow.id}: ${await saved.text()}`).toBe(201);
    }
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
    for (const { id } of [TRIP, OFFER]) {
      const started = await request.post(`/api/workflows/${id}/execute`, {
        data: { initialData: {} }
      });
      expect(started.ok(), `start ${id}: ${await started.text()}`).toBe(true);
    }
    await signInByApi(page.context(), ADMIN);
    await expect.poll(async () => (await waiting()).length, { timeout: 30_000 }).toBe(2);

    // 1 · The tab says how many wait, and who can answer.
    await d.step(1, 'Open Admin → Runs → Waiting for an answer');
    await page.goto('/admin/runs');
    const tab = page.getByRole('tab', { name: t('admin.runs.tabs.waiting') });
    await expect(tab).toContainText('2', { timeout: 20_000 });
    await d.click(tab);
    const row = page.getByRole('row').filter({ hasText: OFFER.name[language] });
    await expect(row).toBeVisible();
    await expect(
      page.getByRole('cell', { name: t('admin.runs.waiting.forOwner'), exact: true })
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-waiting',
      title: 'What waits for an answer',
      description:
        'Each row names the workflow, the step, who can answer and since when it waits. Only the owner can answer the first one.'
    });

    // 2 · The question of the group, with its answer form.
    await d.step(2, 'Answer in place of the group');
    await d.click(row.getByRole('button', { name: t('admin.runs.waiting.answer') }));
    const drawer = page.getByTestId('waiting-answer-drawer');
    await expect(drawer.getByText(OFFER.steps[1].question)).toBeVisible({ timeout: 20_000 });
    await d.pause();
    await d.shot({
      slug: '02-answer',
      title: 'Answer for the group',
      description:
        'The question opens beside the list and says with whose rights the run continues. The read is in the audit log.'
    });
    // The options are in the language the run was started in, not in the admin's.
    await d.click(drawer.getByRole('button', { name: /^(Yes|Ja)$/ }));

    // 3 · The answered question is gone.
    await d.step(3, 'The run goes on');
    await expect(page.getByTestId('runs-notice')).toBeVisible({ timeout: 20_000 });
    await expect(row).toHaveCount(0);
    await d.pause();
    await d.shot({
      slug: '03-answered',
      title: 'The run goes on',
      description: 'The answered question has left the list.'
    });
  }
});
