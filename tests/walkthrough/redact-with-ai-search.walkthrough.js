// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The AI search of the redaction app (#4436, slice 4): the admin picks the
 * model on the app's Redaction card, the user sees that model's name before
 * uploading, and the review lists what the model found next to the patterns
 * and names the model. The journey switches the feature and the AI search
 * on; the cleanup deletes the jobs and puts the app and the feature back.
 */

const APP_ID = 'redact-document';

const TEXTS = {
  en: {
    name: 'tenancy-note.txt',
    body: [
      'Tenancy note',
      '',
      'Jana Weber moved into Lindenstrasse 4, 80331 Munich, on 1 March.',
      'She keeps a small dog, Bello, with the landlord’s consent.',
      'Contact: jana.weber@example.com'
    ].join('\n')
  },
  de: {
    name: 'mietnotiz.txt',
    body: [
      'Mietnotiz',
      '',
      'Jana Weber ist am 1. März in die Lindenstraße 4, 80331 München, eingezogen.',
      'Sie hält mit Zustimmung des Vermieters einen kleinen Hund, Bello.',
      'Kontakt: jana.weber@example.com'
    ].join('\n')
  }
};

let featureWasOn = false;
let original = null;

defineWalkthrough({
  name: 'redact-with-ai-search',
  title: 'Find personal data with the AI search',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    const listed = await request.get('/api/redaction-jobs');
    if (listed.ok()) {
      for (const job of (await listed.json()).items) {
        const deleted = await request.delete(`/api/redaction-jobs/${job.id}`);
        if (!deleted.ok() && deleted.status() !== 404) {
          throw new Error(`Deleting a redaction job failed: HTTP ${deleted.status()}`);
        }
      }
    }
    if (original) {
      const saved = await request.put(`/api/admin/apps/${APP_ID}`, { data: original });
      if (!saved.ok()) throw new Error(`Resetting the app failed: HTTP ${saved.status()}`);
      original = null;
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { redaction: false } });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the feature failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    featureWasOn =
      (await features.json()).items?.find(feature => feature.id === 'redaction')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { redaction: true } });
    expect(switched.ok()).toBe(true);
    original = await (await page.request.get(`/api/admin/apps/${APP_ID}`)).json();
    const saved = await page.request.put(`/api/admin/apps/${APP_ID}`, {
      data: {
        ...original,
        redactionConfig: {
          ...original.redactionConfig,
          engines: ['patterns', 'llm'],
          llmModel: 'e2e-stub'
        }
      }
    });
    expect(saved.ok()).toBe(true);

    // 1 · The admin picks the model of the AI search.
    await page.goto(`/admin/apps/${APP_ID}`);
    const model = page.getByLabel(t('admin.apps.edit.redaction.llmModel'));
    await expect(model).toBeVisible({ timeout: 30_000 });
    await d.step(1, 'The admin picks the model of the AI search');
    await model.scrollIntoViewIfNeeded();
    await d.point(model);
    await d.pause();
    await d.shot({
      slug: '01-admin',
      title: 'The AI search on the Redaction card',
      description:
        'The Redaction card of the app "Redact a document": Patterns and AI search are ticked, the Name search is not. Below them "Model of the AI search" shows the E2E stub model, with the hint that users see its name and that its guardrails only observe.'
    });

    // 2 · The user sees the model's name before uploading.
    await page.goto(`/apps/${APP_ID}`);
    const note = page.getByTestId('redaction-model-note');
    await expect(note).toContainText(look.language === 'de' ? 'E2E-Stub-Modell' : 'E2E stub model');
    await d.step(2, 'The user sees which model reads the file');
    await d.point(note);
    await d.pause();
    await d.shot({
      slug: '02-upload',
      title: 'The model is named before the upload',
      description:
        'The upload area of "Redact a document". Under the note on how long the file is kept, a second note says that the AI search reads the file with the model "E2E stub model".'
    });

    // 3 · What the model found, next to the patterns.
    await d.step(3, 'The review lists what the AI search found');
    await page.getByTestId('redaction-file').setInputFiles({
      name: text.name,
      mimeType: 'text/plain',
      buffer: Buffer.from(text.body, 'utf8')
    });
    const findings = page.getByTestId('redaction-findings');
    await expect(findings).toBeVisible({ timeout: 60_000 });
    await expect(findings.getByText('Jana Weber', { exact: true })).toBeVisible();
    await expect(findings.getByText('Bello', { exact: true })).toBeVisible();
    const models = page.getByTestId('redaction-engine-models');
    await expect(models).toBeVisible();
    await d.point(models);
    await d.pause();
    await d.shot({
      slug: '03-review',
      title: 'The review with the AI search',
      description:
        'A note says the AI search used the model "E2E stub model". The document highlights the name Jana Weber, the address, the dog’s name Bello and the e-mail address. The list "What will be redacted" holds all four, the first three found by the AI search, the e-mail address by the patterns.'
    });
  }
});
