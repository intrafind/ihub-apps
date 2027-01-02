// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/** The options of a model on your own server that keep very long files from holding up everyone else. */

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
  journey: async ({ page, d, t }) => {
    savedModel = fs.readFileSync(MODEL_FILE, 'utf8');
    fs.writeFileSync(
      MODEL_FILE,
      JSON.stringify({
        ...JSON.parse(savedModel),
        provider: 'local',
        supportsTools: 'auto',
        contextWindow: 128000
      })
    );
    await page.request.post('/api/admin/cache/_refresh');

    await page.goto(`/admin/models/${MODEL_ID}`);
    const box = page.getByLabel(t('admin.models.fields.shortPromptsFirst'));
    await expect(box).not.toBeChecked();
    await box.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.click(box);
    await expect(box).toBeChecked();
    const oneLong = page.getByLabel(t('admin.models.fields.oneLongPromptAtATime'));
    await expect(oneLong).not.toBeChecked();
    await d.click(oneLong);
    await expect(oneLong).toBeChecked();
    await d.pause();
    await d.shot({
      slug: '01-short-questions-first',
      title: 'Short questions first',
      description:
        'A model on vLLM has two new options, off by default: short questions overtake very long files, and very long files are answered one at a time.'
    });

    const longest = page.getByLabel(t('admin.models.fields.maxFileTokens'));
    await longest.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.type(longest, '20000');
    await expect(longest).toHaveValue('20000');
    await d.pause();
    await d.shot({
      slug: '02-longest-file',
      title: 'Longest file',
      description:
        'The admin decides how long an uploaded file may be before iHub sends only its matching parts. Empty means no limit.'
    });
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect
      .poll(() => JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8')).maxFileTokens)
      .toBe(20000);

    await page.goto('/apps/file-analysis');
    await d.click(page.getByRole('button', { name: t('commandMenu.label') }));
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('command-menu').getByText(t('integrationPicker.upload')).click();
    await (
      await chooser
    ).setFiles({
      name: 'handbook.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('The handbook explains how requests are handled. '.repeat(4000))
    });
    const note = page.getByTestId('file-sent-in-part').filter({ visible: true });
    await expect(note).toBeVisible({ timeout: 30_000 });
    await d.point(note);
    await d.pause();
    await d.shot({
      slug: '03-note-in-the-chat',
      title: 'The note in the chat',
      description:
        'A user who attaches a longer file reads that the assistant works with the matching parts of it.'
    });
  }
});
