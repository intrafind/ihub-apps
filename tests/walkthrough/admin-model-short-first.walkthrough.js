// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/** The option of a vLLM model that lets short questions overtake very long files. */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODEL_ID = 'e2e-stub';
const MODEL_FILE = path.join(ROOT, 'contents-e2e-walkthrough', 'models', `${MODEL_ID}.json`);

let savedModel = null;

defineWalkthrough({
  name: 'admin-model-short-first',
  title: 'Short questions first on your own model server',
  looks: ['de'],
  cleanup: async ({ request }) => {
    if (savedModel !== null) fs.writeFileSync(MODEL_FILE, savedModel);
    savedModel = null;
    await request.post('/api/admin/cache/_refresh');
  },
  journey: async ({ page, request, d, t }) => {
    savedModel = fs.readFileSync(MODEL_FILE, 'utf8');
    fs.writeFileSync(MODEL_FILE, JSON.stringify({ ...JSON.parse(savedModel), provider: 'local' }));
    await request.post('/api/admin/cache/_refresh');

    await page.goto(`/admin/models/${MODEL_ID}`);
    const box = page.getByLabel(t('admin.models.fields.shortPromptsFirst'));
    await expect(box).not.toBeChecked();
    await box.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.click(box);
    await expect(box).toBeChecked();
    await d.pause();
    await d.shot({
      slug: '01-short-questions-first',
      title: 'Short questions first',
      description:
        'A model on vLLM has a new option, off by default. The text names what the server needs for it.'
    });
  }
});
