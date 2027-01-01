// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A workflow started with its form answers in a chat: the form asks for what
 * the workflow needs, the result is the chat's answer, and the person asks why
 * a step was skipped. The same app opens with the form when it is set so.
 *
 * The model is the e2e stub; its answer about the skipped step is made from
 * what `chat_workflows_list` returned (`workflowQuestionFor`).
 */

const WORKFLOW_ID = 'walkthrough-supplier-check';
const APP_ID = 'walkthrough-supplier-chat';
const TEXT = {
  en: {
    workflow: 'Supplier check',
    app: 'Purchasing assistant',
    supplier: 'Supplier',
    amount: 'Order value',
    question: 'Why did you skip the detailed check?',
    answer: 'did not hold'
  },
  de: {
    workflow: 'Lieferantenprüfung',
    app: 'Einkaufsassistent',
    supplier: 'Lieferant',
    amount: 'Auftragswert',
    question: 'Warum wurde die ausführliche Prüfung übersprungen?',
    answer: 'nicht zutraf'
  }
};
const both = key => ({ en: TEXT.en[key], de: TEXT.de[key] });

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: both('workflow'),
  description: {
    en: 'Checks a supplier against your purchasing rules.',
    de: 'Prüft einen Lieferanten anhand Ihrer Einkaufsregeln.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  chatIntegration: { enabled: true, outputFormat: 'markdown' },
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        supplier: { type: 'text', required: true, label: both('supplier') },
        amount: {
          type: 'select',
          required: true,
          label: both('amount'),
          options: ['< 10.000 €', '> 10.000 €']
        },
        contract: {
          type: 'files',
          label: { en: 'Contract', de: 'Vertrag' },
          description: { en: 'Optional', de: 'Optional' }
        }
      }
    },
    {
      id: 'large',
      kind: 'branch',
      title: { en: 'Order above 10,000 €?', de: 'Auftrag über 10.000 €?' },
      when: { equals: [{ ref: 'input.amount' }, '> 10.000 €'] },
      ifTrue: ['details']
    },
    {
      id: 'details',
      kind: 'write-result',
      title: { en: 'Check in detail', de: 'Ausführlich prüfen' },
      name: 'details.md',
      template: '{{supplier}}',
      variables: { supplier: 'input.supplier' }
    },
    {
      id: 'report',
      kind: 'write-result',
      title: { en: 'Write the result', de: 'Ergebnis schreiben' },
      name: 'result.md',
      template: '**{{supplier}}**: OK ({{amount}})',
      variables: { supplier: 'input.supplier', amount: 'input.amount' },
      after: ['large', 'details']
    }
  ],
  results: { result: 'steps.report.output.artifact.text' }
};

const app = opensWithForm => ({
  id: APP_ID,
  name: both('app'),
  description: {
    en: 'Answers questions about purchasing.',
    de: 'Beantwortet Fragen zum Einkauf.'
  },
  color: '#0F766E',
  icon: 'clipboard',
  system: { en: 'You help with purchasing.', de: 'Du hilfst beim Einkauf.' },
  preferredModel: 'e2e-stub-tools',
  workflows: [WORKFLOW_ID],
  ...(opensWithForm ? { startForm: { enabled: true, workflow: WORKFLOW_ID } } : {}),
  enabled: true
});

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

async function removeAll(request) {
  await request.delete(`/api/admin/apps/${APP_ID}`);
  await request.delete(`/api/workflows/${WORKFLOW_ID}`);
}

defineWalkthrough({
  name: 'workflow-form-chat',
  title: 'Start a workflow from a form and ask about it in the chat',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await removeAll(request);
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const words = TEXT[look.language === 'de' ? 'de' : 'en'];
    const request = page.request;
    expect(
      (await request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await removeAll(request);
    const created = await request.post('/api/workflows', { data: WORKFLOW });
    expect(created.status(), await created.text()).toBe(201);
    const saved = await request.post('/api/admin/apps', { data: app(false) });
    expect(saved.ok(), await saved.text()).toBe(true);

    // 1 · The form asks for what the workflow needs.
    await d.step(1, 'Fill in the form of the workflow');
    await page.goto('/workflows');
    const open = page.getByRole('button', { name: words.workflow, exact: true }).first();
    await open.scrollIntoViewIfNeeded();
    await d.click(open);
    const dialog = page.getByRole('dialog');
    await d.type(dialog.getByLabel(new RegExp(`^${words.supplier}`)), 'Alpenholz GmbH');
    await dialog.getByLabel(new RegExp(`^${words.amount}`)).selectOption('< 10.000 €');
    const inChat = dialog.getByLabel(t('workflows.startModal.placeChat'));
    await expect(inChat).toBeChecked();
    await d.point(dialog.getByTestId('workflow-start-place'));
    await d.pause();
    await d.shot({
      slug: '01-form',
      title: 'The form, and where the workflow starts',
      description:
        'The form asks for every input of the workflow. Below it you choose: in a chat, where you can ask about the result, or on a run page.'
    });

    // 2 · The result is the answer in a new chat.
    await d.step(2, 'The workflow answers in a chat');
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(new RegExp(`/apps/${APP_ID}`));
    await expect(visible(page.getByText(`${words.supplier}: Alpenholz GmbH`))).toBeVisible({
      timeout: 20_000
    });
    await expect(visible(page.getByText('Alpenholz GmbH: OK'))).toBeVisible({ timeout: 30_000 });
    await d.pause();
    await d.shot({
      slug: '02-answer',
      title: 'The result in the chat',
      description:
        'Your message lists what you filled in. The answer comes from the workflow, and the message box is there to go on.'
    });

    // 3 · A question about the run.
    await d.step(3, 'Ask why a step was skipped');
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await d.type(input, words.question);
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    await expect(visible(page.getByText(new RegExp(words.answer)))).toBeVisible({
      timeout: 30_000
    });
    // The answer names the run as what it rests on, not the model's own knowledge.
    await expect(
      visible(page.getByText(t('chatMessage.answerBasis.kind.workflowRun'), { exact: true }))
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-why',
      title: 'Ask about the run',
      description:
        'The assistant looks up the run and answers from it: which step was skipped, and which condition decided that.'
    });

    // 4 · An app can open with the form of a workflow.
    await d.step(4, 'An app that opens with the form');
    const changed = await request.put(`/api/admin/apps/${APP_ID}`, { data: app(true) });
    expect(changed.ok(), await changed.text()).toBe(true);
    await page.goto(`/apps/${APP_ID}`);
    const form = visible(page.getByTestId('workflow-start-form'));
    await expect(form).toBeVisible();
    await d.point(form);
    await d.pause();
    await d.shot({
      slug: '04-app-form',
      title: 'An app that opens with the form',
      description: 'A new chat of this app opens with the form of its workflow.'
    });

    // 5 · Where an admin sets it.
    await d.step(5, 'Choose the form in the app editor');
    await page.goto(`/admin/apps/${APP_ID}`);
    const source = page.getByLabel(t('admin.apps.edit.startFormSource'), { exact: true });
    await expect(source).toHaveValue(WORKFLOW_ID);
    await source.scrollIntoViewIfNeeded();
    await d.point(source);
    await d.pause();
    await d.shot({
      slug: '05-admin',
      title: 'Choose the form in the app editor',
      description:
        'Under "Start chats with a form", the admin chooses the app\'s own input fields or a workflow of the app.'
    });
  }
});
