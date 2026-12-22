// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Models → Routing (`concepts/auto-model-routing-2026-12/`, step 5): the
 * admin sees which models each level can use and what needs a look, tries a
 * message before saving, and saves a change of the rollout.
 *
 * Starts from route mode with one kind of request ("Programming"), written the
 * way an admin would; put back afterwards.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONTENTS = path.join(ROOT, 'contents-e2e-walkthrough');
const ROUTING_FILE = path.join(CONTENTS, 'config', 'modelRouting.json');
const DEFAULT_ROUTING = path.join(ROOT, 'server', 'defaults', 'config', 'modelRouting.json');

const ROUTE = {
  id: 'code',
  name: { en: 'Programming', de: 'Programmierung' },
  description: { en: 'Writing, reviewing or debugging code, scripts or SQL.' },
  examples: ['Write a SQL query that lists the open orders'],
  patterns: ['\\bsql\\b'],
  models: ['e2e-stub-tools']
};

const SAMPLE = {
  en: 'Write a SQL query that lists the open orders.',
  de: 'Schreib eine SQL-Abfrage, die die offenen Bestellungen auflistet.'
};

let savedRouting = null;

async function refresh(request) {
  const response = await request.post('/api/admin/cache/_refresh');
  if (!response.ok()) throw new Error(`Refreshing the config failed: HTTP ${response.status()}`);
}

async function switchOn(request) {
  savedRouting = fs.existsSync(ROUTING_FILE) ? fs.readFileSync(ROUTING_FILE, 'utf8') : null;
  const routing = JSON.parse(fs.readFileSync(DEFAULT_ROUTING, 'utf8'));
  const router = { routes: [ROUTE], defaultRoute: { models: ['e2e-stub'] } };
  fs.writeFileSync(
    ROUTING_FILE,
    `${JSON.stringify({ ...routing, mode: 'route', router }, null, 2)}\n`
  );
  await refresh(request);
}

async function switchOff(request) {
  if (savedRouting !== null) fs.writeFileSync(ROUTING_FILE, savedRouting);
  else if (fs.existsSync(ROUTING_FILE)) fs.unlinkSync(ROUTING_FILE);
  savedRouting = null;
  await refresh(request);
}

defineWalkthrough({
  name: 'admin-model-routing',
  title: 'Set up automatic model choice on its admin page',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await switchOff(request);
  },
  journey: async ({ page, d, look, t }) => {
    await switchOn(page.request);

    // 1 · The page: rollout, approved models per level, what needs a look.
    await d.step(1, 'See which models each level can use');
    await page.goto('/admin/model-routing');
    const coverage = page.getByTestId('model-routing-coverage');
    await expect(coverage).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('tab', { name: t('admin.models.tabs.routing') })).toBeVisible();
    const warnings = page.getByTestId('model-routing-warnings');
    await expect(warnings).toBeVisible();
    await d.point(coverage);
    await d.pause();
    await d.shot({
      slug: '01-levels',
      title: 'Approved models per level',
      description:
        'The Routing tab of the models area: the rollout, the models Automatic may pick at each level, and a warning for each level no model is approved for.'
    });

    // 2 · Try a message before saving.
    await d.step(2, 'Try a message before you save');
    const tryCard = page.getByTestId('model-routing-try');
    await tryCard.scrollIntoViewIfNeeded();
    await d.type(tryCard.getByRole('textbox'), SAMPLE[look.language]);
    await d.click(tryCard.getByRole('button', { name: t('admin.modelRouting.try.run') }));
    const trial = page.getByTestId('model-routing-trial');
    await expect(trial).toBeVisible({ timeout: 10_000 });
    await expect(trial).toContainText(ROUTE.name[look.language] || ROUTE.name.en);
    await d.point(trial);
    await d.pause();
    await d.shot({
      slug: '02-try',
      title: 'What Automatic would do',
      description:
        'The sample is about SQL: the kind of request Programming applies, Automatic picks its model, and each other model says why it was left out.'
    });

    // 3 · Change the rollout: the save bar appears.
    await d.step(3, 'Change the rollout and save');
    const mode = page.locator('#routing-mode');
    await mode.scrollIntoViewIfNeeded();
    await mode.selectOption('observe');
    const save = page.getByRole('button', { name: t('admin.ui.save', 'Save Changes') });
    await expect(save).toBeVisible();
    await d.point(save);
    await d.shot({
      slug: '03-save',
      title: 'Save the change',
      description: 'A changed mode shows the save bar; saving applies to the next message.'
    });
    await d.click(save);
    await expect(save).toBeHidden({ timeout: 10_000 });
  }
});
