// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A workflow starts on new mail: an admin picks a shared mailbox under "When
 * it runs", the Start step gets the parts of a mail as inputs, and Admin →
 * Workflows lists the trigger. The integration, its secret and the workflow are
 * stored over the API. Nobody is connected, so no call goes to Microsoft.
 */

const WORKFLOW_ID = 'walkthrough-mail-triage';
const MAIL_ID = 'walkthrough-mail';
const MAILBOX = 'support@example.com';
const INSTALLED = '/api/admin/integrations/installed';
const CREDENTIALS = '/api/admin/credentials';
const SECRET = {
  id: 'walkthrough-mail-secret',
  name: 'Outlook Mail client secret',
  type: 'secret',
  value: 'e2e-not-a-real-secret'
};

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Sort support mail', de: 'Support-Mails sortieren' },
  description: {
    en: 'Writes a note for each mail to support.',
    de: 'Schreibt eine Notiz zu jeder Mail an den Support.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start' },
    {
      id: 'note',
      kind: 'write-result',
      title: { en: 'Write the note', de: 'Notiz schreiben' },
      name: 'note.md',
      template: 'Note'
    }
  ],
  results: { note: 'steps.note.output.artifact.text' }
};

defineWalkthrough({
  name: 'workflow-mail-trigger',
  title: 'Start a workflow on new mail in a shared mailbox',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await request.delete(`${INSTALLED}/${MAIL_ID}`);
    await request.delete(`${CREDENTIALS}/${SECRET.id}`);
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const features = await request.put('/api/admin/features', { data: { workflows: true } });
    expect(features.ok(), 'switch on workflows').toBe(true);
    const secret = await request.post(CREDENTIALS, { data: SECRET });
    expect(secret.ok(), `credential: ${await secret.text()}`).toBe(true);
    const installed = await request.post(INSTALLED, {
      data: {
        id: MAIL_ID,
        definition: 'com.intrafind/outlook-mail',
        enabled: true,
        values: {
          tenantId: '00000000-1111-2222-3333-444444444444',
          clientId: '55555555-6666-7777-8888-999999999999',
          clientSecretRef: SECRET.id,
          sharedMailboxes: [MAILBOX]
        },
        auth: { mode: 'oauth-user' }
      }
    });
    expect(installed.ok(), `install: ${await installed.text()}`).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const saved = await request.post('/api/workflows', { data: WORKFLOW });
    expect(saved.status(), `save: ${await saved.text()}`).toBe(201);

    const section = page.getByTestId('workflow-triggers');
    const saveBar = () => page.getByRole('region', { name: t('admin.ui.saveBar.label') });

    // 1 · Start on new mail in the shared mailbox.
    await d.step(1, 'Choose the mailbox under "When it runs"');
    await page.goto(`/admin/workflows/${WORKFLOW_ID}/edit`);
    await expect(section).toBeVisible({ timeout: 20_000 });
    await d.click(section.getByTestId('add-mail-trigger'));
    const trigger = section.getByTestId('trigger-mail');
    await trigger.getByLabel(t('workflows.triggers.mailbox')).selectOption({ label: MAILBOX });
    await trigger.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-mailbox',
      title: 'Start on new mail',
      description:
        'The workflow starts once for each new mail in the mailbox. Whoever has not connected Outlook Mail yet is asked to.'
    });

    // 2 · The Start step has the parts of a mail as inputs.
    await d.step(2, 'The Start step has the parts of a mail');
    const input = page.locator('input[value="mailSubject"]').first();
    await d.click(page.getByRole('heading', { level: 3 }).getByRole('button', { name: /Start$/ }));
    await expect(input).toBeVisible();
    await input.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '02-start-inputs',
      title: 'The mail as inputs',
      description:
        'The Start step got an input for each part of a mail, such as the subject and the text. Later steps can use them.'
    });

    // 3 · Saved, and listed under Admin → Workflows.
    await d.step(3, 'Save, and see it under Admin, Workflows');
    await d.click(saveBar().getByRole('button', { name: t('admin.ui.save') }));
    await expect(saveBar()).toHaveCount(0, { timeout: 20_000 });
    await page.goto('/admin/workflows');
    const row = page
      .getByTestId('workflow-triggers-panel')
      .getByRole('row')
      .filter({ hasText: MAILBOX });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-admin',
      title: 'Listed for the administrator',
      description:
        'Admin → Workflows lists the workflow with its mailbox and whom it runs as, and can pause it.'
    });
  }
});
