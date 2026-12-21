// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Warn and "Send anyway" (#4432, slice 4): a guardrail that warns stops a
 * message before any model call and shows a dialog that names the guardrail
 * and what it found. The admin allowed overruling it with a reason, so the
 * user can send the message anyway; the chat marks the message and the
 * answer arrives.
 *
 * The guardrail is created through the admin API. The model is the stub of
 * the test stack, which answers `E2E reply to: <message> (turn N)`.
 */

const GUARDRAIL_ID = 'walkthrough-send-anyway';

const QUESTIONS = {
  en: 'Summarise the plan for Project Falcon.',
  de: 'Fasse den Plan für Project Falcon zusammen.'
};

const REASONS = {
  en: 'Approved by the project lead.',
  de: 'Von der Projektleitung freigegeben.'
};

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Project code names', de: 'Projekt-Codenamen' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'wordlist', label: 'codenames', words: ['Project Falcon'] }],
  action: 'warn',
  override: { allowed: true, reasonRequired: true },
  message: {
    en: 'Code names of projects should not be sent to an AI model.',
    de: 'Codenamen von Projekten sollten nicht an ein KI-Modell gesendet werden.'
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
  name: 'guardrail-send-anyway',
  title: 'A guardrail warns before a message is sent, and the user sends it anyway',
  looks: ['phone', 'dark', 'de'],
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
    const question = QUESTIONS[look.language];
    await putGuardrail(page.request);
    const input = await openChat(page, t);

    // 1 · The message names a code name: the dialog stops it before any model call.
    await d.step(1, 'A message that names a code name');
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const dialog = page.getByTestId('guardrail-warning-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByText(`E2E reply to: ${question}`)).toHaveCount(0);
    await d.pause();
    await d.shot({
      slug: '01-warning-dialog',
      title: 'The guardrail warns',
      description:
        'The dialog names the content rule ("Project code names") and what it found (a listed word), says that sending it anyway is recorded, and asks for a reason because the admin requires one.'
    });

    // 2 · The user gives a reason and sends it anyway.
    await d.step(2, 'Give a reason and send it anyway');
    await d.type(page.getByTestId('guardrail-reason'), REASONS[look.language]);
    await d.click(page.getByTestId('guardrail-send-anyway'));
    await expect(dialog).toHaveCount(0);
    const answer = page
      .getByText(`E2E reply to: ${question}`, { exact: false })
      .filter({ visible: true })
      .first();
    await expect(answer).toBeVisible();
    const mark = page.getByTestId('guardrail-override-mark').filter({ visible: true }).first();
    await expect(mark).toBeVisible();
    await d.point(mark);
    await d.pause();
    await d.shot({
      slug: '02-sent-anyway',
      title: 'The message is sent and marked',
      description:
        'The answer arrives. Under the message, the chat notes that it was sent despite the content rule, with the reason. The same note is stored with the chat and shown when it is opened again.'
    });
  }
});
