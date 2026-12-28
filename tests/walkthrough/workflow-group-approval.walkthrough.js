// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A workflow asks a group, and the group answers from the Notifications page; deleting the
 * workflow says what stops with it.
 *
 * The workflow is saved through the admin API with an Ask a person step whose
 * Who answers names the Admins group, the group of the demo admin the
 * walkthrough signs in as. It calls no model. The cleanup deletes the
 * workflow and switches the feature off.
 */

const WORKFLOW_ID = 'walkthrough-group-approval';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Send an offer', de: 'Angebot senden' },
  description: {
    en: 'Asks Legal before an offer goes out.',
    de: 'Fragt die Rechtsabteilung, bevor ein Angebot hinausgeht.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        customer: { type: 'text', required: true, label: { en: 'Customer', de: 'Kunde' } }
      }
    },
    {
      id: 'approve',
      kind: 'ask-person',
      title: { en: 'Approve the offer', de: 'Angebot freigeben' },
      question: 'May the offer go to {{customer}}?',
      variables: { customer: { ref: 'input.customer' } },
      answer: 'text',
      approvers: ['admins']
    },
    {
      id: 'note',
      kind: 'write-result',
      title: { en: 'Write the note', de: 'Notiz schreiben' },
      name: 'offer.md',
      template: '# Offer for {{customer}}\n\nApproval: {{answer}}',
      variables: { customer: 'input.customer', answer: 'steps.approve.output.answer' },
      after: ['approve']
    }
  ],
  triggers: [
    {
      id: 'monday',
      type: 'schedule',
      cron: '0 8 * * 1',
      timezone: 'Europe/Berlin',
      initialData: { customer: 'ACME' }
    }
  ],
  results: { note: 'steps.note.output.artifact' }
};

defineWalkthrough({
  name: 'workflow-group-approval',
  title: 'A workflow asks a group; the group answers from the Notifications page',
  looks: ['de'],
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
    const de = look.language === 'de';

    // 1 · Who answers the Ask a person step.
    await page.goto(`/admin/workflows/${WORKFLOW_ID}/edit`);
    const stepTitle = de ? WORKFLOW.steps[1].title.de : WORKFLOW.steps[1].title.en;
    const stepButton = page.getByRole('button', {
      name: new RegExp(`^Step \\d+: ${stepTitle}|^Schritt \\d+: ${stepTitle}`)
    });
    await expect(stepButton).toBeVisible({ timeout: 15_000 });
    await d.click(stepButton);
    const approvers = page.getByTestId('step-approvers');
    await expect(approvers).toBeVisible();
    await expect(approvers.getByRole('checkbox', { name: /\(admins\)$/ })).toBeChecked();
    await approvers.scrollIntoViewIfNeeded();
    await d.step(1, t('workflows.stepEditor.fields.approvers'));
    await d.point(approvers);
    await d.pause();
    await d.shot({
      slug: '01-who-answers',
      title: 'Who answers',
      description:
        'An Ask a person step names the groups that answer it. Here Admins answer instead of the person who started the run.'
    });

    // 2 · The question waits on the Notifications page of the group's members.
    const started = await request.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
      data: { initialData: { customer: 'ACME' } }
    });
    expect(started.ok(), 'start the run').toBe(true);
    await page.goto('/notifications');
    const section = page.getByTestId('activity-approvals');
    await expect(section).toBeVisible({ timeout: 20_000 });
    const card = section.getByTestId('activity-approval').first();
    await expect(card.getByText('May the offer go to ACME?')).toBeVisible();
    await d.type(card.getByRole('textbox'), de ? 'Ja, freigegeben' : 'Yes, approved');
    await d.step(2, t('activity.sections.approvals'));
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '02-notifications',
      title: 'Waiting for your group',
      description:
        'The question appears for every member of the group, with the workflow it belongs to. One answer continues the run.'
    });
    await d.click(card.getByRole('button', { name: t('workflows.checkpoint.submit') }));
    await expect(section).toBeHidden({ timeout: 20_000 });

    // 3 · Deleting the workflow says what stops with it.
    await page.goto('/admin/workflows');
    const name = de ? WORKFLOW.name.de : WORKFLOW.name.en;
    await page
      .getByRole('searchbox')
      .or(page.getByPlaceholder(/Search workflows|Workflows durchsuchen/))
      .first()
      .fill(name);
    // The table of schedules and webhooks names the workflow too.
    const removeButton = page.getByRole('button', {
      name: t('admin.workflows.delete'),
      exact: true
    });
    const row = page.getByRole('row').filter({ hasText: name }).filter({ has: removeButton });
    await expect(row).toBeVisible({ timeout: 15_000 });
    await d.click(row.getByRole('button', { name: t('admin.workflows.delete'), exact: true }));
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/schedule or webhook|Zeitplan oder Webhook/)).toBeVisible();
    await d.step(3, t('admin.workflows.delete'));
    await d.point(dialog);
    await d.pause();
    await d.shot({
      slug: '03-delete',
      title: 'What stops with it',
      description:
        'The delete dialog lists the apps, agents and groups that name the workflow, and its schedules and webhooks, which stop with it.'
    });
    await d.click(dialog.getByRole('button', { name: t('common.cancel') }));
  }
});
