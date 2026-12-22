// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A guardrail finds names with an entity model (#4434, slices 4 and 5): an
 * entity model is a model of its own type on the Models page, next to the
 * chat models; a guardrail uses it, and Try it marks the name in a sample.
 * A new entity model can start from the catalogue, with its licence.
 *
 * The journey downloads nothing: the model is an NER service this journey
 * starts on 127.0.0.1. It marks the names of the samples.
 */

const GUARDRAIL_ID = 'walkthrough-entity-model';
const MODEL_ID = 'walkthrough-ner';
const NAMES = /Anna Berg|Jonas Wolf/gu;

const SAMPLES = {
  en: 'Please send the contract to Anna Berg in legal.',
  de: 'Bitte schick den Vertrag an Anna Berg in der Rechtsabteilung.'
};

/** The stub NER service: the `/pooling` contract with the names it finds. Started once. */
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

/** The NER service as an entity model on the Models page. */
const entityModel = url => ({
  id: MODEL_ID,
  modelId: 'company/ner',
  modelType: 'entities',
  provider: 'ner-service',
  url,
  name: { en: 'Company NER service', de: 'NER-Dienst der Firma' },
  description: {
    en: 'Finds names in German and English text.',
    de: 'Findet Namen in deutschem und englischem Text.'
  },
  enabled: true,
  entities: {
    kinds: { PERSON: 'name', ADDRESS: 'address' },
    languages: ['de', 'en'],
    minScore: 0.5,
    licence: { model: 'Own model' }
  }
});

async function putModel(request, url) {
  const existing = await request.get(`/api/admin/models/${MODEL_ID}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/models/${MODEL_ID}`, { data: entityModel(url) })
    : await request.post('/api/admin/models', { data: entityModel(url) });
  if (!response.ok()) throw new Error(`Saving the entity model failed: HTTP ${response.status()}`);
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
    // The guardrail first: a model a guardrail reads with is not deleted.
    const removed = await request.delete(`/api/admin/guardrails/${GUARDRAIL_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the guardrail failed: HTTP ${removed.status()}`);
    }
    const model = await request.delete(`/api/admin/models/${MODEL_ID}`);
    if (!model.ok() && model.status() !== 404) {
      throw new Error(`Deleting the entity model failed: HTTP ${model.status()}`);
    }
  },
  journey: async ({ page, d, look, t }) => {
    const service = await nerService();
    {
      await putModel(page.request, service.url);

      // 1 · Entity models are models of their own type on the Models page.
      await page.goto('/admin/models?type=entities');
      const row = page.getByText('walkthrough-ner', { exact: true });
      await expect(row).toBeVisible();
      await d.step(1, 'See the entity models on the Models page');
      await d.point(row);
      await d.shot({
        slug: '01-entity-models',
        title: 'Entity models on the Models page',
        description:
          'The Models page lists entity models next to the chat models; the type filter shows only them. Here: the company NER service.'
      });

      // 2 · Its settings: which of its entity types is which kind, and its licence.
      await page.goto(`/admin/models/${MODEL_ID}`);
      const settings = page.getByTestId('entity-model-settings');
      await expect(settings).toBeVisible();
      await settings.scrollIntoViewIfNeeded();
      await d.step(2, 'Set what the model finds');
      await d.point(settings);
      await d.shot({
        slug: '02-entity-model-settings',
        title: 'An entity model and its settings',
        description:
          'The model maps its entity types to kinds: PERSON is a name, ADDRESS an address. It drops finds below a confidence of 0.5 and records its licence.'
      });

      // 3 · A guardrail uses the model.
      await putGuardrail(page.request);
      await page.goto(`/admin/guardrails/${GUARDRAIL_ID}`);
      const detector = page.getByTestId('guardrail-entity-detector');
      await expect(detector).toBeVisible();
      await expect(detector.getByRole('combobox')).toHaveValue(MODEL_ID);
      await detector.scrollIntoViewIfNeeded();
      await d.step(3, 'Use the model in a guardrail');
      await d.point(detector);
      await d.shot({
        slug: '03-entity-detector',
        title: 'An entity model in a guardrail',
        description:
          'Under How to detect, the guardrail reads with the company NER service and looks for names only, at a confidence of 0.6 or more. It masks them before the message goes to the model.'
      });

      // 4 · Try it marks the name.
      const tryIt = page.getByTestId('guardrail-try-it');
      await tryIt.scrollIntoViewIfNeeded();
      await d.step(4, 'Try a sample');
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
        slug: '04-try-it',
        title: 'Try it with the entity model',
        description:
          'The model finds the name in the sample, and Try it marks it. In a chat, the model would get a placeholder such as [NAME_1] instead.'
      });

      // 5 · A new entity model can start from the catalogue (not saved here).
      await page.goto('/admin/models/new');
      await page.getByLabel(t('admin.models.fields.modelType')).selectOption('entities');
      const catalogue = page.getByTestId('entity-model-catalogue');
      await expect(catalogue).toBeVisible();
      await d.step(5, 'Add a model from the catalogue');
      await catalogue.selectOption('privaite-pii-minilm');
      await expect(page.getByLabel(t('admin.models.fields.id'))).toHaveValue('privaite-pii-minilm');
      await catalogue.scrollIntoViewIfNeeded();
      await d.point(page.getByTestId('entity-model-settings'));
      await d.shot({
        slug: '05-from-catalogue',
        title: 'A new entity model from the catalogue',
        description:
          'Type Entity model, then a model of the catalogue: its settings and licence are filled in. After saving, Install files downloads it and checks every file.'
      });
    }
  }
});
