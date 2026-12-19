// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Content guardrails (#4432): a guardrail with a word list refuses a message
 * that names the word, before any model call; on answers, it withdraws an
 * answer that names it and puts the administrator's message in its place.
 *
 * The guardrail is created through the admin API (the admin page comes in a
 * later slice). The model is the stub of the test stack, which answers
 * `E2E reply to: <message> (turn N)`, so its answer repeats the word.
 */

const GUARDRAIL_ID = 'walkthrough-codename';

const MESSAGES = {
  en: 'The code name of this project may not be sent to an AI model.',
  de: 'Der Codename dieses Projekts darf nicht an ein KI-Modell gesendet werden.'
};

const QUESTIONS = {
  en: 'What do you know about Project Falcon?',
  de: 'Was weißt du über Project Falcon?'
};

/** The guardrail, on the message or on the answer. */
const guardrail = stages => ({
  id: GUARDRAIL_ID,
  name: { en: 'Project code names', de: 'Projekt-Codenamen' },
  enabled: true,
  stages,
  detectors: [{ type: 'wordlist', label: 'codenames', words: ['Project Falcon'] }],
  action: 'block',
  message: MESSAGES,
  appliesTo: { platform: true }
});

async function putGuardrail(request, stages) {
  const existing = await request.get(`/api/admin/guardrails/${GUARDRAIL_ID}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/guardrails/${GUARDRAIL_ID}`, { data: guardrail(stages) })
    : await request.post('/api/admin/guardrails', { data: guardrail(stages) });
  if (!response.ok()) throw new Error(`Saving the guardrail failed: HTTP ${response.status()}`);
}

/** The visible copy of a text: the chat also holds a hidden one for screen readers. */
const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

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
  name: 'content-guardrails',
  title: 'A content guardrail refuses a message and withdraws an answer',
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
    const question = QUESTIONS[look.language];
    const message = MESSAGES[look.language];

    // 1 · A guardrail on messages: the message is refused before any model call.
    await putGuardrail(page.request, ['input']);
    let input = await openChat(page, t);
    await d.step(1, 'A message that names a blocked word');
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const refused = shown(page, message);
    await expect(refused).toBeVisible();
    await expect(shown(page, `E2E reply to: ${question}`)).toHaveCount(0);
    await d.point(refused);
    await d.pause();
    await d.shot({
      slug: '01-message-refused',
      title: 'The message is refused',
      description:
        'The chat shows the administrator\'s message instead of an answer, under a line that names the guardrail ("Project code names") and what it found (a listed word). No model was called, and there is no Retry.'
    });

    // 2 · The same guardrail on answers: the answer is withdrawn.
    await putGuardrail(page.request, ['output']);
    input = await openChat(page, t);
    await d.step(2, 'An answer that names the word is withdrawn');
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const withdrawn = page.getByTestId('guardrail-notice-blocked').filter({ visible: true });
    await expect(withdrawn).toBeVisible();
    await expect(shown(page, message)).toBeVisible();
    await expect(shown(page, `E2E reply to: ${question}`)).toHaveCount(0);
    await d.point(withdrawn);
    await d.pause();
    await d.shot({
      slug: '02-answer-withdrawn',
      title: 'The answer is withdrawn',
      description:
        'The answer would have repeated "Project Falcon". It is replaced by the administrator\'s message, under a line that names the guardrail and what it found.'
    });
  }
});
