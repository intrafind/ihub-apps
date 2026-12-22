// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Comparing guardrail evaluations (#4433): an admin measures a guardrail,
 * adds patterns to it, measures it again and compares both evaluations; an
 * entity model's result shows precision and recall at each minimum
 * confidence.
 *
 * The guardrail and both evaluations are made through the admin API. The
 * entity model is a stand-in NER service on a local port, added on the
 * Models page through the admin API.
 */

const GUARDRAIL_ID = 'walkthrough-compare';
const MODEL_ID = 'walkthrough-ner';
const SET_ID = 'shipped-de-mixed-v1';

const guardrail = patterns => ({
  id: GUARDRAIL_ID,
  name: { en: 'Contact and bank details', de: 'Kontakt- und Bankdaten' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns }],
  action: 'observe',
  message: {
    en: 'Contact and bank details should not be sent to an AI model.',
    de: 'Kontakt- und Bankdaten sollten nicht an ein KI-Modell gesendet werden.'
  },
  appliesTo: { platform: true }
});

let nerService = null;

/** A stand-in for a NER service: two capitalised words are a name, longer ones surer. */
async function startNerService(request) {
  nerService = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      const { data } = JSON.parse(body || '{}');
      const text = String(data?.text || '');
      const entities = [];
      for (const match of text.matchAll(/\b\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+\b/gu)) {
        const start = [...text.slice(0, match.index)].length;
        entities.push({
          entity: 'B-PER',
          score: match[0].length > 12 ? 0.93 : 0.64,
          text: match[0],
          start,
          end: start + [...match[0]].length
        });
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: { entities } }));
    });
  });
  await new Promise(resolve => nerService.listen(0, '127.0.0.1', resolve));
  const model = {
    id: MODEL_ID,
    modelId: 'walkthrough/ner',
    modelType: 'entities',
    provider: 'ner-service',
    url: `http://127.0.0.1:${nerService.address().port}`,
    name: { en: 'Names model', de: 'Namensmodell' },
    description: { en: 'Finds names.', de: 'Findet Namen.' },
    enabled: true,
    entities: { kinds: { PER: 'name' }, licence: { model: 'Apache-2.0' } }
  };
  const existing = await request.get(`/api/admin/models/${MODEL_ID}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/models/${MODEL_ID}`, { data: model })
    : await request.post('/api/admin/models', { data: model });
  if (!response.ok()) throw new Error(`Saving the entity model failed: HTTP ${response.status()}`);
}

async function saveGuardrail(request, patterns) {
  const existing = await request.get(`/api/admin/guardrails/${GUARDRAIL_ID}`);
  const data = guardrail(patterns);
  const response = existing.ok()
    ? await request.put(`/api/admin/guardrails/${GUARDRAIL_ID}`, { data })
    : await request.post('/api/admin/guardrails', { data });
  if (!response.ok()) throw new Error(`Saving the guardrail failed: HTTP ${response.status()}`);
}

/** Start an evaluation and wait until it is done. */
async function evaluate(request, detectors) {
  const started = await request.post('/api/admin/guardrail-eval/runs', {
    data: { setId: SET_ID, detectors }
  });
  if (!started.ok()) throw new Error(`Starting the evaluation failed: HTTP ${started.status()}`);
  const { id } = await started.json();
  await expect
    .poll(
      async () => (await (await request.get(`/api/admin/guardrail-eval/runs/${id}`)).json()).state,
      { timeout: 30000 }
    )
    .toBe('done');
  return id;
}

defineWalkthrough({
  name: 'guardrail-eval-compare',
  title: 'An admin compares two evaluations of a guardrail',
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
    const model = await request.delete(`/api/admin/models/${MODEL_ID}`);
    if (!model.ok() && model.status() !== 404) {
      throw new Error(`Deleting the entity model failed: HTTP ${model.status()}`);
    }
    if (nerService) await new Promise(resolve => nerService.close(resolve));
    nerService = null;
  },
  journey: async ({ page, d, t }) => {
    await startNerService(page.request);
    // First only e-mail addresses, then also IBANs and phone numbers.
    await saveGuardrail(page.request, ['email']);
    const before = await evaluate(page.request, [{ kind: 'guardrail', guardrailId: GUARDRAIL_ID }]);
    await saveGuardrail(page.request, ['email', 'iban', 'phone']);
    const after = await evaluate(page.request, [
      { kind: 'guardrail', guardrailId: GUARDRAIL_ID },
      { kind: 'detector', type: 'entities', model: MODEL_ID }
    ]);

    // 1 · Tick both evaluations.
    await page.goto('/admin/guardrails/evaluation');
    const runs = page.getByTestId('eval-run-row');
    await expect(runs).toHaveCount(2);
    await d.step(1, 'Tick two evaluations');
    for (const row of await runs.all()) {
      await d.click(
        row.getByRole('checkbox', {
          name: new RegExp(t('admin.guardrails.evaluation.compare.pickLabel'), 'i')
        })
      );
    }
    const open = page.getByRole('link', { name: t('admin.guardrails.evaluation.compare.open') });
    await expect(open).toBeVisible();
    await d.point(open);
    await d.pause();
    await d.shot({
      slug: '01-pick',
      title: 'Two evaluations ticked',
      description:
        'Under Admin → Guardrails → Evaluation, tick two finished evaluations. The older one is "before".'
    });

    // 2 · Before and after, per kind.
    await d.step(2, 'Compare them');
    await d.click(open);
    await expect(page).toHaveURL(new RegExp(`left=${before}&right=${after}`));
    const table = page.getByTestId('eval-compare-table');
    await expect(table).toBeVisible();
    await d.point(table);
    await d.pause();
    await d.shot({
      slug: '02-compare',
      title: 'Before and after, per kind',
      description:
        'Precision, recall, missed and invented passages of each evaluation, and how each changed. IBANs and phone numbers are new; the phone pattern also invents some. The last row adds up only the kinds both evaluations cover.'
    });

    // 3 · An entity model by confidence.
    await d.step(3, 'Read a model by confidence');
    await page.goto(`/admin/guardrails/evaluation/runs/${after}`);
    const thresholds = page.getByTestId('eval-thresholds');
    await expect(thresholds).toBeVisible();
    await thresholds.scrollIntoViewIfNeeded();
    await d.point(thresholds);
    await d.pause();
    await d.shot({
      slug: '03-thresholds',
      title: 'An entity model by confidence',
      description:
        'A model gives each finding a confidence. The table shows precision and recall if only findings at or above a minimum count: fewer invented names, more missed ones.'
    });
  }
});
