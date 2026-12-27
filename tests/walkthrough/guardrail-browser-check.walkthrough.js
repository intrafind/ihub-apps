// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The browser check of the content guardrails (#4432, level 1): an admin turns
 * on the check in the browser for a guardrail that warns about IBANs; a person
 * types an IBAN and sees "Looks like: 1 IBAN" under the field; on Send the
 * dialog offers "Send masked", and the model gets `<pii type='iban' id='1'/>` instead, while
 * the answer shows the IBAN again (#4434 Q5).
 *
 * The guardrail is created through the admin API. The model is the stub of
 * the test stack, which answers `E2E reply to: <message> (turn N)`, so its
 * answer shows what the model got.
 */

const GUARDRAIL_ID = 'walkthrough-browser-check';
const IBAN = 'DE89 3704 0044 0532 0130 00';

const QUESTIONS = {
  en: `Please transfer the deposit to ${IBAN} today.`,
  de: `Bitte überweise die Kaution heute an ${IBAN}.`
};

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Bank details', de: 'Bankdaten' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns: ['iban'] }],
  action: 'warn',
  message: {
    en: 'Bank details should not be sent to an AI model.',
    de: 'Bankdaten sollten nicht an ein KI-Modell gesendet werden.'
  },
  appliesTo: { platform: true },
  browser: { enabled: true, mode: 'active' }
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
  name: 'guardrail-browser-check',
  title: 'A guardrail checks a message while it is typed, and the person sends it masked',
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

    // 1 · The admin's setting: the check in the browser, and what it exposes.
    await page.goto(`/admin/guardrails/${GUARDRAIL_ID}`);
    const section = page.getByTestId('guardrail-section-browser');
    await expect(section).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await expect(
      section.getByRole('radio', { name: t('admin.guardrails.edit.browserActive') })
    ).toBeChecked();
    await d.step(1, 'Turn on the check in the browser');
    await d.point(section);
    await d.pause();
    await d.shot({
      slug: '01-admin-setting',
      title: 'The check in the browser',
      description:
        'On the edit page of a guardrail: Off, Test mode (nobody is warned, the Safety report counts) or Active. When it is on, the page says that the word lists and patterns are sent to the browsers of the people it applies to.'
    });

    // 2 · While typing: a line under the field says what it found.
    const input = await openChat(page, t);
    await d.step(2, 'Type a message with an IBAN');
    await d.type(input, question);
    const line = page.getByTestId('composer-guardrail-findings').filter({ visible: true }).first();
    await expect(line).toBeVisible();
    await d.point(line);
    await d.pause();
    await d.shot({
      slug: '02-found-while-typing',
      title: 'Found while typing',
      description:
        'Before anything is sent, a line under the message field says "Looks like: 1 IBAN". Nothing has left the browser yet.'
    });

    // 3 · On Send, the dialog offers to mask it.
    await d.step(3, 'Send: the dialog offers Send masked');
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const masked = page.getByTestId('guardrail-send-masked');
    await expect(masked).toBeVisible();
    await d.point(masked);
    await d.pause();
    await d.shot({
      slug: '03-dialog',
      title: 'Asked before sending',
      description:
        "The dialog names the content rule and what it found, and offers Send masked, Send anyway and Edit message. It says that Send masked replaces what was found with placeholders such as <pii type='iban' id='1'/>."
    });

    // 4 · The model gets the placeholder, never the IBAN; the answer shows
    // the IBAN again, from this browser tab (#4434 Q5).
    const sent = [];
    page.on('request', request => {
      if (request.method() === 'POST') sent.push(request.postData() || '');
    });
    await d.step(4, 'Send it masked');
    await d.click(masked);
    const sentQuestion = page
      .getByText("<pii type='iban' id='1'/>", { exact: false })
      .filter({ visible: true })
      .first();
    await expect(sentQuestion).toBeVisible();
    const answer = page
      .getByText(/E2E reply to: /)
      .filter({ hasText: IBAN, visible: true })
      .first();
    await expect(answer).toBeVisible();
    expect(sent.some(body => body.includes("<pii type='iban' id='1'/>"))).toBe(true);
    expect(sent.some(body => body.includes('3704 0044'))).toBe(false);
    await d.point(answer);
    await d.pause();
    await d.shot({
      slug: '04-sent-masked',
      title: 'Sent masked, answered with the real value',
      description:
        "The message went out with <pii type='iban' id='1'/> in place of the IBAN, and the question in the chat shows what was sent. The test model repeats what it got; the answer shows the IBAN again, because this browser tab kept it. The IBAN never left the browser."
    });
  }
});
