// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Masking (#4434, slice 1): a guardrail with the action "Mask" sends the
 * model placeholders such as <pii type='email' id='1'/> instead of the values it finds, and
 * the answer shows the real values again. A "Protected" chip above the answer
 * says what was masked, by kind and count.
 *
 * The guardrail is created through the admin API. The model is the stub of
 * the test stack, which answers `E2E reply to: <message> (turn N)`: it
 * echoes the placeholders it received, and the chat puts the values back.
 */

const GUARDRAIL_ID = 'walkthrough-masking';

const MESSAGES = {
  en: 'Draft a reply to max.mustermann@example.com about the refund to DE89 3704 0044 0532 0130 00.',
  de: 'Entwirf eine Antwort an max.mustermann@example.com zur Erstattung auf DE89 3704 0044 0532 0130 00.'
};

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Contact and bank details', de: 'Kontakt- und Bankdaten' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns: ['email', 'iban'] }],
  action: 'mask',
  message: {
    en: 'Contact and bank details are sent to the model as placeholders.',
    de: 'Kontakt- und Bankdaten gehen als Platzhalter an das Modell.'
  },
  appliesTo: { platform: true }
};

async function putGuardrail(request) {
  const existing = await request.get(`/api/admin/guardrails/${GUARDRAIL_ID}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/guardrails/${GUARDRAIL_ID}`, { data: guardrail })
    : await request.post('/api/admin/guardrails', { data: guardrail });
  if (!response.ok()) throw new Error(`Saving the guardrail failed: HTTP ${response.status()}`);
}

async function openChat(page, t) {
  await page.goto('/apps/chat');
  await page.waitForFunction(() => {
    const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
    return Boolean(saved && JSON.parse(saved).selectedModel);
  });
  // The page renders again once the user's language and the app settle;
  // text typed before that is lost.
  await page.waitForLoadState('networkidle');
  const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
  await expect(input).toBeEditable();
  return input;
}

defineWalkthrough({
  name: 'guardrail-masking',
  title: 'A guardrail masks values for the model, and the answer shows them again',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/admin/guardrails/${GUARDRAIL_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the guardrail failed: HTTP ${removed.status()}`);
    }
    const response = await request.get('/api/chats');
    if (!response.ok()) return;
    const { items } = await response.json();
    for (const chat of items) await request.delete(`/api/chats/${chat.id}`);
  },
  journey: async ({ page, d, look, t }) => {
    const message = MESSAGES[look.language];
    await putGuardrail(page.request);

    // 1 · The admin chose "Mask": the form offers the masking settings.
    await page.goto(`/admin/guardrails/${GUARDRAIL_ID}`);
    const options = page.getByTestId('guardrail-mask-options');
    await expect(options).toBeVisible();
    await options.scrollIntoViewIfNeeded();
    await d.step(1, 'A guardrail that masks');
    await d.point(options);
    await d.shot({
      slug: '01-mask-options',
      title: 'The action Mask',
      description:
        'The guardrail replaces e-mail addresses and IBANs by placeholders before the model reads the message. It checks only what is sent, and the admin decides whether people see the real values in the answer and whether images and files, which cannot be masked, may pass.'
    });

    // 2 · The chat: the model got placeholders, the person sees the values.
    const input = await openChat(page, t);
    await d.step(2, 'A message with an e-mail address and an IBAN');
    await d.type(input, message);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const answer = page
      .getByText(`E2E reply to: ${message}`, { exact: false })
      .filter({ visible: true })
      .first();
    await expect(answer).toBeVisible();
    const chip = page.getByTestId('guardrail-notice-masked').filter({ visible: true }).first();
    await expect(chip).toBeVisible();
    await d.click(chip.getByRole('button'));
    await expect(chip.getByText('<pii', { exact: false })).toHaveCount(0);
    await d.point(chip);
    await d.pause();
    await d.shot({
      slug: '02-protected',
      title: 'Protected',
      description:
        "The model received <pii type='email' id='1'/> and <pii type='iban' id='1'/> and echoed them; the answer shows the real values again. The chip above the answer says that two values were sent as placeholders, by kind, never the values."
    });
  }
});
