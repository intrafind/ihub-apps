// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Routes of "Automatisch" (`concepts/auto-model-routing-2026-12/`, step 4): the
 * admin describes a kind of request ("Programming") with a pattern and the models
 * that suit it. A message that matches goes to that route's model, and About this
 * answer names the route. A later message without a pattern stays on that model.
 *
 * Set up the way an admin does it: `modelRouting.json` in route mode with one route
 * and a default route, then a cache refresh; put back afterwards.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONTENTS = path.join(ROOT, 'contents-e2e-walkthrough');
const ROUTING_FILE = path.join(CONTENTS, 'config', 'modelRouting.json');
const DEFAULT_ROUTING = path.join(ROOT, 'server', 'defaults', 'config', 'modelRouting.json');
const CODE_MODEL = path.join(CONTENTS, 'models', 'e2e-stub-tools.json');

const ROUTE = {
  id: 'code',
  name: { en: 'Programming', de: 'Programmierung' },
  description: { en: 'Writing, reviewing or debugging code, scripts or SQL.' },
  examples: ['Write a SQL query that lists the open orders'],
  patterns: ['\\bsql\\b'],
  models: ['e2e-stub-tools']
};

const MESSAGES = {
  en: {
    code: 'Write a SQL query that lists the open orders.',
    thanks: 'Thanks! And sorted by date?'
  },
  de: {
    code: 'Schreib eine SQL-Abfrage, die die offenen Bestellungen auflistet.',
    thanks: 'Danke! Und nach Datum sortiert?'
  }
};

let savedRouting = null;

async function refresh(request) {
  const response = await request.post('/api/admin/cache/_refresh');
  if (!response.ok()) throw new Error(`Refreshing the config failed: HTTP ${response.status()}`);
}

/** Route mode with the route "Programming"; everything else goes to the stub model. */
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

const nameOf = (file, language) => {
  const { name } = JSON.parse(fs.readFileSync(file, 'utf8'));
  return name[language] || name.en;
};

/** Type a message and send it; type again when the composer was drawn anew meanwhile. */
async function send(page, d, input, text, t) {
  await d.type(input, text);
  await expect(async () => {
    if ((await input.inputValue()) !== text) await input.fill(text);
    await page
      .getByRole('button', { name: t('common.send'), exact: true })
      .click({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

defineWalkthrough({
  name: 'model-routing-routes',
  title: 'Automatic picks the model meant for the kind of request',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const response = await request.get('/api/chats');
    if (response.ok()) {
      const { items } = await response.json();
      await Promise.all(items.map(chat => request.delete(`/api/chats/${chat.id}`)));
    }
    await switchOff(request);
  },
  journey: async ({ page, d, look, t }) => {
    await switchOn(page.request);
    const codeModel = nameOf(CODE_MODEL, look.language);
    const routeName = ROUTE.name[look.language] || ROUTE.name.en;

    await page.goto('/apps/chat');
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    // The model list loads once more after the config refresh above.
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});

    // 1 · A SQL question: the route "Programming" picks its model, and says so.
    await d.step(1, 'A question about code goes to the model meant for it');
    const picker = page
      .getByTitle(t('appConfig.selectModel'), { exact: true })
      .filter({ visible: true })
      .first();
    const menu = page.getByRole('menu', { name: t('appConfig.selectModel') });
    const automatic = menu.getByRole('menuitem').first();
    await expect(async () => {
      if (!(await menu.isVisible())) await d.click(picker);
      await expect(automatic).toContainText(t('modelRouting.router.badge'), { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await d.click(automatic);
    await send(page, d, input, MESSAGES[look.language].code, t);
    const chips = page.getByTestId('answer-basis-chip').filter({ visible: true });
    await expect(chips).toHaveCount(1, { timeout: 30_000 });
    await d.click(chips.last());
    const reason = page.getByTestId('answer-basis-routing').filter({ visible: true });
    await expect(reason).toBeVisible();
    await expect(reason).toContainText(routeName);
    await expect(reason).toContainText(codeModel);
    await d.point(reason);
    await d.pause();
    await d.shot({
      slug: '01-route',
      title: 'The model meant for code',
      description: `About this answer: Automatic chose ${codeModel}, because the message is about ${routeName}.`
    });
    await page.keyboard.press('Escape');

    // 2 · A follow-up without a pattern: the chat stays on that model.
    await d.step(2, 'A follow-up stays on the same model');
    await send(page, d, input, MESSAGES[look.language].thanks, t);
    await expect(chips).toHaveCount(2, { timeout: 30_000 });
    await d.click(chips.last());
    await expect(reason).toBeVisible();
    await expect(reason).toContainText(codeModel);
    await expect(reason).toContainText(t('modelRouting.reason.sticky'));
    await d.point(reason);
    await d.pause();
    await d.shot({
      slug: '02-stays',
      title: 'The chat stays on its model',
      description: `The follow-up matches no route; the chat stays on ${codeModel} while it is allowed.`
    });
  }
});
