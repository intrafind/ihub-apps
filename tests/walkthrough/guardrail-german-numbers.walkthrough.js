// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Guardrails: the built-in patterns for German personal numbers
 * (social security, health insurance, VAT ID, ID card and passport). An
 * administrator ticks them in a guardrail and tries a sample: only the
 * numbers with a valid check digit are marked.
 *
 * All numbers are documented test values; the order number next to them
 * looks like a health insurance number but fails its check digit.
 */

const GUARDRAIL_ID = 'walkthrough-german-numbers';

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'German personal numbers', de: 'Deutsche Personennummern' },
  enabled: true,
  stages: ['input'],
  scope: ['userMessage', 'attachments'],
  detectors: [
    {
      type: 'builtin',
      patterns: ['deTaxId', 'deSocialSecurity', 'deHealthInsurance', 'deVatId', 'deIdCard']
    }
  ],
  action: 'observe',
  unattended: 'observe',
  message: {
    en: 'Personal numbers may not be sent to an AI model.',
    de: 'Personennummern dürfen nicht an ein KI-Modell gesendet werden.'
  },
  appliesTo: { platform: true }
};

// Short: the video types key by key, and a step must finish within 15 s.
const SAMPLES = {
  en: 'SSN 65 170839 J 003, KVNR A123456780, VAT DE136695976, passport C01X00T47, order A123456781',
  de: 'RV-Nr. 65 170839 J 003, KVNR A123456780, USt DE136695976, Reisepass C01X00T47, Bestellung A123456781'
};

async function putGuardrail(request) {
  const existing = await request.get(`/api/admin/guardrails/${GUARDRAIL_ID}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/guardrails/${GUARDRAIL_ID}`, { data: guardrail })
    : await request.post('/api/admin/guardrails', { data: guardrail });
  if (!response.ok()) throw new Error(`Saving the guardrail failed: HTTP ${response.status()}`);
}

defineWalkthrough({
  name: 'guardrail-german-numbers',
  title: 'Guardrails: find German social security, health insurance, VAT and ID card numbers',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/admin/guardrails/${GUARDRAIL_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the guardrail failed: HTTP ${removed.status()}`);
    }
  },
  journey: async ({ page, d, look, t }) => {
    await putGuardrail(page.request);

    // 1 · The built-in patterns, with the new German numbers ticked.
    await page.goto(`/admin/guardrails/${GUARDRAIL_ID}`);
    const detect = page.getByTestId('guardrail-section-detect');
    await expect(detect).toBeVisible();
    await detect.scrollIntoViewIfNeeded();
    await d.step(1, 'The German numbers among the built-in patterns');
    await d.point(detect.getByText(t('admin.guardrails.kind.deIdCard')));
    await d.shot({
      slug: '01-patterns',
      title: 'Built-in patterns',
      description:
        'Under "How to detect" the built-in patterns now also list German social security numbers, health insurance numbers, VAT IDs, ID card and passport numbers, tax numbers, number plates, commercial register numbers and postal codes, and IP, MAC and Bitcoin addresses, each with an example. This guardrail has the German numbers with a check digit ticked.'
    });

    // 2 · Try it: only numbers with a valid check digit are marked.
    const tryIt = page.getByTestId('guardrail-try-it');
    await tryIt.scrollIntoViewIfNeeded();
    await d.step(2, 'Only numbers with a valid check digit count');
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
        'The social security, health insurance, VAT and passport numbers are marked with their kind. The order number looks like a health insurance number, but its check digit is wrong, so it is not marked. The passport number has no check digit and counts because the word "passport" stands right before it.'
    });

    // 3 · Each built-in pattern shows its rule, and can be copied to change it.
    const rule = page.getByTestId('guardrail-rule-deTaxNumber');
    await rule.scrollIntoViewIfNeeded();
    await d.step(3, 'Show a rule and copy it as an own pattern');
    await d.click(rule.locator('summary'));
    await expect(rule.getByRole('button', { name: t('admin.guardrails.rule.copy') })).toBeVisible();
    await d.click(rule.getByRole('button', { name: t('admin.guardrails.rule.copy') }));
    await d.point(rule);
    await d.shot({
      slug: '03-rule',
      title: 'The rule of a built-in pattern',
      description:
        'Show the rule opens the regex of the pattern and says what is checked beyond it, here the word before a tax number. Copy as own pattern adds the regex as a pattern of this guardrail, to change it there; the copy keeps only the regex.'
    });
  }
});
