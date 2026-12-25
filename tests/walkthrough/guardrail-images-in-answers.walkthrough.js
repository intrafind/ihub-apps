// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A guardrail that checks answers says what happens to images in an answer,
 * which it cannot read: let them through, record them, or refuse the answer.
 */

const GUARDRAIL_ID = 'walkthrough-images-in-answers';

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Answers with personal data', de: 'Antworten mit persönlichen Daten' },
  enabled: true,
  stages: ['output'],
  detectors: [{ type: 'builtin', patterns: ['email', 'iban'] }],
  action: 'block',
  nonTextAnswers: 'record',
  message: {
    en: 'This answer was withdrawn.',
    de: 'Diese Antwort wurde zurückgezogen.'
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

defineWalkthrough({
  name: 'guardrail-images-in-answers',
  title: 'Guardrails: choose what happens to images in answers',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/admin/guardrails/${GUARDRAIL_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the guardrail failed: HTTP ${removed.status()}`);
    }
  },
  journey: async ({ page, d, t }) => {
    await putGuardrail(page.request);
    await page.goto(`/admin/guardrails/${GUARDRAIL_ID}`);
    const choice = page.getByTestId('guardrail-non-text-answers');
    await expect(choice).toBeVisible();
    await choice.scrollIntoViewIfNeeded();
    await d.step(1, 'Images in answers');
    await d.click(
      choice.getByRole('radio', { name: t('admin.guardrails.edit.nonTextAnswers_block') })
    );
    await d.point(choice);
    await d.shot({
      slug: '01-images-in-answers',
      title: 'Images in answers',
      description:
        'A guardrail that checks answers reads their text, not the images a model creates. It lets them through, lets them through and records it in the Safety report, or refuses the answer.'
    });
  }
});
