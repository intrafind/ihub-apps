// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A person approves a drafted answer: the Ask a person step names the text,
 * a member of the group changes it under Notifications and approves it, and the
 * run goes on with the changed text. The workflow calls no model and no mail
 * system; the mail and the draft are fixed texts.
 */

const WORKFLOW_ID = 'walkthrough-text-approval';
const CHANGED = 'Dear Ms Berg, your order ships on Monday.';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Answer support mail', de: 'Support-Mails beantworten' },
  description: {
    en: 'Asks the support team before an answer is saved.',
    de: 'Fragt das Support-Team, bevor eine Antwort gespeichert wird.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        mailText: { type: 'text', label: { en: 'Text of the mail', de: 'Text der Mail' } },
        reply: { type: 'text', label: { en: 'Answer', de: 'Antwort' } }
      }
    },
    {
      id: 'review',
      kind: 'ask-person',
      title: { en: 'Approve the answer', de: 'Antwort freigeben' },
      question: 'Save this answer to the mail?\n\n{{mail}}',
      answer: 'review',
      draft: '{{reply}}',
      variables: { mail: { ref: 'input.mailText' }, reply: { ref: 'input.reply' } },
      approvers: ['admins']
    },
    {
      id: 'note',
      kind: 'write-result',
      title: { en: 'Save the answer', de: 'Antwort speichern' },
      name: 'answer.md',
      template: '{{text}}',
      variables: { text: 'steps.review.output.text' }
    }
  ],
  results: { note: 'steps.note.output.artifact' }
};

defineWalkthrough({
  name: 'workflow-text-approval',
  title: 'Approve a drafted answer, or change it first',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const features = await request.put('/api/admin/features', { data: { workflows: true } });
    expect(features.ok(), 'switch on workflows').toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const saved = await request.post('/api/workflows', { data: WORKFLOW });
    expect(saved.status(), `save: ${await saved.text()}`).toBe(201);
    const title = WORKFLOW.steps[1].title[look.language === 'de' ? 'de' : 'en'];

    // 1 · The step asks for a text to approve.
    await d.step(1, 'Choose "A text to approve"');
    await page.goto(`/admin/workflows/${WORKFLOW_ID}/edit`);
    const step = page.getByRole('button', { name: new RegExp(`\\d+: ${title}`) });
    await expect(step).toBeVisible({ timeout: 20_000 });
    await d.click(step);
    const draft = page.getByLabel(new RegExp(`^${t('workflows.stepEditor.fields.draft')}`));
    await expect(draft).toHaveValue('{{reply}}');
    await draft.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-step',
      title: 'A text to approve',
      description:
        'The Ask a person step shows a question and the text to approve, and names the groups whose members may answer.'
    });

    // 2 · A member of the group changes the text and approves it.
    const started = await request.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
      data: {
        initialData: {
          mailText: 'When does my order ship? Regards, Ida Berg',
          reply: 'Dear Ms Berg, your order ships soon.'
        }
      }
    });
    expect(started.ok(), 'start the run').toBe(true);
    const { executionId } = await started.json();
    await d.step(2, 'Change the answer and approve it');
    await page.goto('/notifications');
    const card = page.getByTestId('activity-approval').first();
    await expect(card).toBeVisible({ timeout: 20_000 });
    const text = card.getByLabel(t('workflows.checkpoint.draft'));
    await expect(text).toHaveValue('Dear Ms Berg, your order ships soon.');
    await text.fill('');
    await d.type(text, CHANGED);
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '02-approve',
      title: 'Change and approve',
      description:
        'Under Notifications, a member of the group sees the mail and the drafted answer. They can change the answer, then approve or reject it.'
    });
    await d.click(card.getByRole('button', { name: t('workflows.checkpoint.approve') }));
    await expect(page.getByTestId('activity-approval')).toHaveCount(0, { timeout: 20_000 });

    // 3 · The run went on with the changed text.
    await d.step(3, 'The run uses the approved text');
    await page.goto(`/workflows/executions/${executionId}`);
    await expect(page.getByText(CHANGED).first()).toBeVisible({ timeout: 20_000 });
    await d.pause();
    await d.shot({
      slug: '03-result',
      title: 'The approved text',
      description: 'The next step got the text as it was approved, not the first draft.'
    });
  }
});
