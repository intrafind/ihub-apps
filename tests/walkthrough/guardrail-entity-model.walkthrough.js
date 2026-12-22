// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A guardrail finds names with an entity model (#4434, slices 4 and 5): the
 * admin sees the model iHub offers, with its licence and training data, and
 * a model already on the server; a guardrail uses that model, and Try it
 * marks the name in a sample.
 *
 * The journey downloads nothing: the model on the server is an NER service
 * this journey starts on 127.0.0.1, placed by hand in the walkthrough's own
 * contents directory. It marks the names of the samples.
 */

const GUARDRAIL_ID = 'walkthrough-entity-model';
const MODEL_ID = 'walkthrough-ner';
const NAMES = /Anna Berg|Jonas Wolf/gu;

const SAMPLES = {
  en: 'Please send the contract to Anna Berg in legal.',
  de: 'Bitte schick den Vertrag an Anna Berg in der Rechtsabteilung.'
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODELS_DIR = path.join(ROOT, 'contents-e2e-walkthrough', 'data', 'entity-models');

/**
 * The stub NER service: the `/pooling` contract with the names it finds.
 * Started once for every look: iHub reads the list of models again only
 * every 10 seconds, so a new address per look would still be the old one.
 */
let started = null;
function nerService() {
  started ??= startNerService();
  return started;
}

async function startNerService() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => (raw += chunk));
    req.on('end', () => {
      const text = JSON.parse(raw || '{}')?.data?.text || '';
      const entities = [...text.matchAll(NAMES)].map(match => ({
        entity: 'PERSON',
        score: 0.97,
        start: [...text.slice(0, match.index)].length,
        end: [...text.slice(0, match.index)].length + [...match[0]].length
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { entities } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  // Never holds the test process open.
  server.unref();
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

async function placeModel(url) {
  const dir = path.join(MODELS_DIR, MODEL_ID);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'labels.json'),
    JSON.stringify({
      name: 'Company NER service',
      languages: ['de', 'en'],
      kinds: { PERSON: 'name', ADDRESS: 'address' },
      service: { url, model: 'ner' },
      licence: { model: 'Own model' }
    })
  );
}

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Names of people', de: 'Namen von Personen' },
  enabled: true,
  stages: ['input', 'toolArguments'],
  scope: ['userMessage', 'attachments'],
  detectors: [{ type: 'entities', model: MODEL_ID, kinds: ['name'], minScore: 0.6 }],
  action: 'mask',
  onError: 'closed',
  message: {
    en: 'Names are replaced before the message goes to the model.',
    de: 'Namen werden ersetzt, bevor die Nachricht an das Modell geht.'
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
  name: 'guardrail-entity-model',
  title: 'A guardrail finds names with an entity model',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/admin/guardrails/${GUARDRAIL_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the guardrail failed: HTTP ${removed.status()}`);
    }
    await fs.rm(path.join(MODELS_DIR, MODEL_ID), { recursive: true, force: true });
  },
  journey: async ({ page, d, look, t }) => {
    const service = await nerService();
    {
      await placeModel(service.url);

      // 1 · The models: the one iHub offers and the one on this server.
      await page.goto('/admin/guardrails/entity-models');
      const offered = page.getByTestId('entity-model-privaite-pii-minilm');
      await expect(offered).toBeVisible();
      await expect(page.getByTestId(`entity-model-${MODEL_ID}`)).toBeVisible();
      await d.step(1, 'See the entity models');
      await offered.locator('details summary').click();
      await d.point(offered);
      await d.shot({
        slug: '01-entity-models',
        title: 'Entity models',
        description:
          'The model iHub offers, with its licence and the data sets it was trained on, and an Install button. Below it, a model the admin placed on the server: here the company NER service.'
      });

      // 2 · The guardrail uses the placed model.
      await putGuardrail(page.request);
      await page.goto(`/admin/guardrails/${GUARDRAIL_ID}`);
      const detector = page.getByTestId('guardrail-entity-detector');
      await expect(detector).toBeVisible();
      await expect(detector.getByRole('combobox')).toHaveValue(MODEL_ID);
      await detector.scrollIntoViewIfNeeded();
      await d.step(2, 'Use the model in a guardrail');
      await d.point(detector);
      await d.shot({
        slug: '02-entity-detector',
        title: 'An entity model in a guardrail',
        description:
          'Under How to detect, the guardrail reads with the company NER service and looks for names only, at a confidence of 0.6 or more. It masks them before the message goes to the model.'
      });

      // 3 · Try it marks the name.
      const tryIt = page.getByTestId('guardrail-try-it');
      await tryIt.scrollIntoViewIfNeeded();
      await d.step(3, 'Try a sample');
      await d.type(
        tryIt.getByRole('textbox', { name: t('admin.guardrails.tryIt.sample') }),
        SAMPLES[look.language] || SAMPLES.en
      );
      await d.click(tryIt.getByRole('button', { name: t('admin.guardrails.tryIt.run') }));
      const marked = page.getByTestId('guardrail-try-it-text');
      await expect(marked).toBeVisible();
      await expect(marked.locator('mark')).toContainText('Anna Berg');
      await marked.evaluate(element => element.scrollIntoView({ block: 'center' }));
      await d.point(marked);
      await d.shot({
        slug: '03-try-it',
        title: 'Try it with the entity model',
        description:
          'The model finds the name in the sample, and Try it marks it. In a chat, the model would get a placeholder such as [NAME_1] instead.'
      });
    }
  }
});
