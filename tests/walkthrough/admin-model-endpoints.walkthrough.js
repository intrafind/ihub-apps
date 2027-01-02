// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * One model on several servers (#3692): the admin adds a second server to a
 * model that has one URL, gives it its own limit, saves, and tests the model.
 * Both addresses are the model stub of the suite, under its two local names.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODEL_ID = 'e2e-stub';
const MODEL_FILE = path.join(ROOT, 'contents-e2e-walkthrough', 'models', `${MODEL_ID}.json`);

let savedModel = null;

defineWalkthrough({
  name: 'admin-model-endpoints',
  title: 'Run one model on several servers',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    if (savedModel !== null) fs.writeFileSync(MODEL_FILE, savedModel);
    savedModel = null;
    await request.post('/api/admin/cache/_refresh');
  },
  journey: async ({ page, d, t }) => {
    savedModel = fs.readFileSync(MODEL_FILE, 'utf8');
    const { url } = JSON.parse(savedModel);
    const secondName = 'my-model-fp8';
    const second = url.replace('127.0.0.1', 'localhost');

    // 1 · A model has one API URL.
    await page.goto(`/admin/models/${MODEL_ID}`);
    const add = page.getByRole('button', { name: t('admin.models.endpoints.add') });
    await expect(add).toBeVisible();
    await expect(page.locator('#url')).toHaveValue(url);
    await d.step(1, 'A model with one server');
    await add.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(add);
    await d.pause();
    await d.shot({
      slug: '01-one-server',
      title: 'A model with one server',
      description: 'Below the API URL, the admin can add another server that runs the same model.'
    });

    // 2 · The URL becomes the first server of a list.
    await d.step(2, 'Add a second server');
    await d.click(add);
    const list = page.getByTestId('model-endpoints');
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await d.type(page.locator('[id="endpoints.1.url"]'), second);
    await d.type(page.locator('[id="endpoints.1.modelId"]'), secondName);
    await d.type(page.locator('[id="endpoints.1.concurrency"]'), '8');
    await list.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '02-two-servers',
      title: 'Two servers',
      description:
        'The API URL is now the first server. A server can have its own model name, limit and API key; an empty field takes the setting of the model.'
    });

    // 3 · Saved, and shown again.
    await d.step(3, 'Save and open the model again');
    const saved = page.waitForResponse(
      response =>
        response.url().includes(`/api/admin/models/${MODEL_ID}`) &&
        response.request().method() === 'PUT'
    );
    await d.click(page.getByRole('button', { name: t('admin.ui.save') }));
    expect((await saved).ok()).toBe(true);
    expect(JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8'))).toMatchObject({
      endpoints: [{ url }, { url: second, modelId: secondName, concurrency: 8 }]
    });
    // The save returns to the list of models.
    await expect(page).toHaveURL(/\/admin\/models$/);
    await page.goto(`/admin/models/${MODEL_ID}`);
    await expect(page.locator('[id="endpoints.1.url"]')).toHaveValue(second);

    // 4 · The test asks every server.
    await d.step(4, 'Test every server');
    await d.click(page.getByRole('button', { name: t('admin.models.test'), exact: true }));
    await expect(page.getByTestId('model-test-result')).toContainText(
      t('admin.models.testResults.success'),
      { timeout: 30_000 }
    );
    await d.pause();
    await d.shot({
      slug: '03-tested',
      title: 'Both servers answer',
      description: 'The test asks every server and names the first one that does not answer.'
    });
  }
});
