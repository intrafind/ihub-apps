// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Guardrail evaluation (#4433): an admin measures a guardrail on the shipped
 * sample texts before it warns, reads the result per kind, opens the texts
 * behind a number, and sees the last result in the guardrail list.
 *
 * The guardrail is created through the admin API, so the journey does not
 * depend on the shipped guardrails' state.
 */

const GUARDRAIL_ID = 'walkthrough-evaluation';

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Contact and bank details', de: 'Kontakt- und Bankdaten' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns: ['email', 'phone', 'iban'] }],
  action: 'observe',
  message: {
    en: 'Contact and bank details should not be sent to an AI model.',
    de: 'Kontakt- und Bankdaten sollten nicht an ein KI-Modell gesendet werden.'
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
  name: 'guardrail-evaluation',
  title: 'An admin measures a guardrail on sample texts before it warns',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    const runs = await request.get('/api/admin/guardrail-eval/runs');
    if (runs.ok()) {
      const { items } = await runs.json();
      for (const run of items) await request.delete(`/api/admin/guardrail-eval/runs/${run.id}`);
    }
    const removed = await request.delete(`/api/admin/guardrails/${GUARDRAIL_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the guardrail failed: HTTP ${removed.status()}`);
    }
  },
  journey: async ({ page, d, look, t }) => {
    await putGuardrail(page.request);

    // 1 · Pick the sample texts and the guardrail.
    await page.goto(`/admin/guardrails/evaluation?guardrail=${GUARDRAIL_ID}`);
    const form = page.getByRole('region', { name: t('admin.guardrails.evaluation.newRun') });
    await expect(form).toBeVisible();
    // The name of the shipped German set, as server/defaults/guardrail-eval/index.json gives it.
    const setName = look.language === 'de' ? 'Deutsche gemischte Texte' : 'German mixed texts';
    await form.getByRole('radio', { name: new RegExp(setName) }).check();
    await expect(
      form.getByRole('checkbox', { name: new RegExp(guardrail.name[look.language]) })
    ).toBeChecked();
    await d.step(1, 'Pick sample texts and the guardrail');
    await d.point(form);
    await d.pause();
    await d.shot({
      slug: '01-new-evaluation',
      title: 'A new evaluation',
      description:
        'Under Admin → Guardrails → Evaluation: the shipped German and English sample texts, 100 each, and the guardrails to measure. Keys and passwords of the installation are never measured.'
    });

    // 2 · The result per kind.
    await d.step(2, 'Start it and read the result');
    await d.click(form.getByRole('button', { name: t('admin.guardrails.evaluation.start') }));
    const table = page.getByTestId(`eval-result-guardrail:${GUARDRAIL_ID}`);
    await expect(table).toBeVisible({ timeout: 15000 });
    await d.point(table);
    await d.pause();
    await d.shot({
      slug: '02-result',
      title: 'The result per kind',
      description:
        'Per kind: expected, right, missed and invented passages, precision and recall. Names and addresses say "Not covered": patterns cannot find them. Tax IDs that look like phone numbers show up as invented phone numbers.'
    });

    // 3 · The texts behind a number.
    await d.step(3, 'Open the texts behind a number');
    const invented = table
      .getByRole('row', { name: new RegExp(t('admin.guardrails.kind.phone')) })
      .getByRole('button')
      .last();
    await d.click(invented);
    const drawer = page.getByTestId('eval-items-drawer');
    await expect(drawer.getByTestId('eval-text').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-texts',
      title: 'The texts behind a number',
      description:
        'The texts the guardrail got wrong: underlined is what the sample says should be found, outlined what was found, and each passage is named with its outcome in words.'
    });
    await page.keyboard.press('Escape');

    // 4 · The last result in the guardrail list.
    await d.step(4, 'See the last result in the list');
    await page.goto('/admin/guardrails');
    const row = page.getByTestId(`guardrail-row-${GUARDRAIL_ID}`);
    const badge = row.getByTestId('last-evaluation');
    await expect(badge).toBeVisible();
    await d.point(badge);
    await d.pause();
    await d.shot({
      slug: '04-list',
      title: 'The last result in the guardrail list',
      description:
        'Each guardrail that was evaluated shows its last precision and recall. After its patterns change it says Stale. The confirmation of a switch to warn or block shows the same result.'
    });
  }
});
