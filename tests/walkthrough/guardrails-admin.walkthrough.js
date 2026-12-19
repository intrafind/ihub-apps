// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Guardrails and Usage Reports → Safety (#4432 slice 3): an
 * administrator sees what a guardrail in observe mode found, tries a sample,
 * is asked before it starts blocking, and reads the Safety report.
 *
 * A guardrail for IBANs in observe mode is created through the admin API, and
 * one chat message with an IBAN gives it a hit: observe mode lets the message
 * through and records the event.
 */

const GUARDRAIL_ID = 'walkthrough-iban';

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Bank details', de: 'Bankdaten' },
  enabled: true,
  stages: ['input'],
  scope: ['userMessage', 'attachments'],
  detectors: [{ type: 'builtin', patterns: ['iban', 'email'] }],
  action: 'observe',
  unattended: 'observe',
  message: {
    en: 'Bank details may not be sent to an AI model.',
    de: 'Bankdaten dürfen nicht an ein KI-Modell gesendet werden.'
  },
  appliesTo: { platform: true }
};

const MESSAGES = {
  en: 'Please check the transfer to DE89 3704 0044 0532 0130 00.',
  de: 'Bitte prüfe die Überweisung an DE89 3704 0044 0532 0130 00.'
};

const SAMPLES = {
  en: 'Hi, my IBAN is DE89 3704 0044 0532 0130 00, write to max.mustermann@example.com.',
  de: 'Hallo, meine IBAN ist DE89 3704 0044 0532 0130 00, schreib an max.mustermann@example.com.'
};

async function putGuardrail(request) {
  const existing = await request.get(`/api/admin/guardrails/${GUARDRAIL_ID}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/guardrails/${GUARDRAIL_ID}`, { data: guardrail })
    : await request.post('/api/admin/guardrails', { data: guardrail });
  if (!response.ok()) throw new Error(`Saving the guardrail failed: HTTP ${response.status()}`);
}

/** One chat message with an IBAN: observe mode lets it through and records a hit. */
async function sendMessageWithIban(page, t, text) {
  await page.goto('/apps/chat');
  await page.waitForFunction(() => {
    const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
    return Boolean(saved && JSON.parse(saved).selectedModel);
  });
  await page.waitForLoadState('networkidle');
  const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
  await expect(input).toBeEditable();
  await input.fill(text);
  await page.getByRole('button', { name: t('common.send'), exact: true }).click();
  await expect(
    page.getByText(`E2E reply to: ${text}`).filter({ visible: true }).first()
  ).toBeVisible();
}

defineWalkthrough({
  name: 'guardrails-admin',
  title: 'Guardrails: see what a guardrail found, try it, switch it to block',
  looks: ['dark', 'de', 'phone'],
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
    await putGuardrail(page.request);
    await sendMessageWithIban(page, t, MESSAGES[look.language]);

    // 1 · The list: what each guardrail checks and does, and its hits.
    await page.goto('/admin/guardrails');
    const row = page.getByTestId(`guardrail-row-${GUARDRAIL_ID}`);
    await expect(row).toBeVisible();
    await expect(row.getByText(t('admin.guardrails.list.reviewHits'))).toBeVisible();
    await d.step(1, 'Guardrails and what they found in 7 days');
    await d.point(row);
    await d.shot({
      slug: '01-list',
      title: 'The guardrails',
      description:
        'Each guardrail with what it checks (message or answer), how it detects, where it applies, its action and its hits of the last 7 days. "Bank details" only records: the row says how many messages it recorded and links to them. The shipped "Personal data" guardrail is off and offers "Turn on in observe mode".'
    });

    // 2 · Try it: a sample with its hits marked.
    await d.click(row.getByRole('link', { name: t('common.edit') }));
    const tryIt = page.getByTestId('guardrail-try-it');
    await tryIt.scrollIntoViewIfNeeded();
    await d.step(2, 'Try a sample before switching');
    await d.type(
      tryIt.getByRole('textbox', { name: t('admin.guardrails.tryIt.sample') }),
      SAMPLES[look.language]
    );
    await d.click(tryIt.getByRole('button', { name: t('admin.guardrails.tryIt.run') }));
    const marked = page.getByTestId('guardrail-try-it-text');
    await expect(marked).toBeVisible();
    await marked.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(marked);
    await d.shot({
      slug: '02-try-it',
      title: 'Try it',
      description:
        'The sample is checked with the settings of the form, saved or not, and each hit is marked with what it is (an IBAN, an e-mail address). The sample is not saved anywhere.'
    });

    // 3 · Switching to block asks first, with what it would have blocked.
    const actionSection = page.getByTestId('guardrail-section-action');
    await actionSection.scrollIntoViewIfNeeded();
    await d.click(
      actionSection.getByRole('radio', { name: t('admin.guardrails.action.block'), exact: true })
    );
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await d.step(3, 'Asked before it starts blocking');
    await d.point(dialog);
    await d.shot({
      slug: '03-confirm-block',
      title: 'Asked before blocking',
      description:
        'A guardrail that only recorded is about to block. The dialog says how many messages of how many people it would have blocked in the last 7 days, and what people will see.'
    });
    await d.click(dialog.getByRole('button', { name: t('common.cancel') }));

    // 4 · Leave out models that run on our own servers.
    const applies = page.getByTestId('guardrail-section-applies');
    await applies.scrollIntoViewIfNeeded();
    const externalOnly = applies.getByRole('checkbox', {
      name: t('admin.guardrails.edit.externalOnly')
    });
    await d.click(externalOnly);
    await expect(externalOnly).toBeChecked();
    await d.step(4, 'Check only models outside the company');
    await d.point(applies);
    await d.shot({
      slug: '04-external-only',
      title: 'Only models outside the company',
      description:
        'The guardrail skips models marked "Runs on our own servers" under Admin → Models, so only cloud models are checked. A model that is not marked counts as outside.'
    });

    // 5 · The Safety report.
    await page.goto('/admin/usage?tab=safety');
    const safety = page.getByTestId('usage-safety');
    await expect(safety).toBeVisible();
    await expect(page.getByTestId('safety-guardrails')).toBeVisible();
    await d.step(5, 'The Safety report');
    await d.point(page.getByTestId('safety-kpi-events'));
    await d.shot({
      slug: '05-safety',
      title: 'Usage Reports → Safety',
      description:
        'What the guardrails did in the range against the previous period: events, blocked, warned, recorded only, sent anyway, errors and people. Below: events over time, each guardrail, where they fired and the events themselves, with the kinds found and never the text.'
    });
    const events = page.getByTestId('safety-events');
    await events.scrollIntoViewIfNeeded();
    await expect(
      events
        .getByRole('cell', { name: 'Bank details' })
        .or(events.getByRole('cell', { name: 'Bankdaten' }))
        .first()
    ).toBeVisible();
    await d.point(events);
    await d.shot({
      slug: '06-safety-events',
      title: 'Guardrail events',
      description:
        'Each event with its time, guardrail, what it found by kind, message or answer, the action, the user as the tracking mode records them, the app, and a link to the request.'
    });
  }
});
