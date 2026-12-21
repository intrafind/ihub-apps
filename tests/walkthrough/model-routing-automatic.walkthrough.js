// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * "Automatisch" in the chat (`concepts/auto-model-routing-2026-12/`, step 3): the
 * router at the top of the model picker; a harmless message runs on the everyday
 * model, a message with an IBAN on the model cleared for confidential data; each
 * answer's About this answer names the model and says why, and the chat header shows the level.
 *
 * Routing is switched on the way an admin does it: `modelRouting.json` in route mode
 * and a clearance on the stub model with tools, then a cache refresh. Both are put
 * back afterwards.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONTENTS = path.join(ROOT, 'contents-e2e-walkthrough');
const ROUTING_FILE = path.join(CONTENTS, 'config', 'modelRouting.json');
const DEFAULT_ROUTING = path.join(ROOT, 'server', 'defaults', 'config', 'modelRouting.json');
const CLEARED_MODEL = path.join(CONTENTS, 'models', 'e2e-stub-tools.json');

const MESSAGES = {
  en: { hello: 'What can you do?', iban: 'Please pay the invoice to DE02 1203 0000 0000 2020 51.' },
  de: {
    hello: 'Was kannst du?',
    iban: 'Bitte überweise die Rechnung an DE02 1203 0000 0000 2020 51.'
  }
};

let savedRouting = null;
let savedModel = null;

async function refresh(request) {
  const response = await request.post('/api/admin/cache/_refresh');
  if (!response.ok()) throw new Error(`Refreshing the config failed: HTTP ${response.status()}`);
}

/** Route mode for every app, and the stub model with tools cleared for confidential data. */
async function switchOn(request) {
  savedRouting = fs.existsSync(ROUTING_FILE) ? fs.readFileSync(ROUTING_FILE, 'utf8') : null;
  savedModel = fs.readFileSync(CLEARED_MODEL, 'utf8');
  const routing = JSON.parse(fs.readFileSync(DEFAULT_ROUTING, 'utf8'));
  fs.writeFileSync(ROUTING_FILE, `${JSON.stringify({ ...routing, mode: 'route' }, null, 2)}\n`);
  const model = JSON.parse(savedModel);
  fs.writeFileSync(
    CLEARED_MODEL,
    `${JSON.stringify({ ...model, dataHandling: { maxSensitivity: 'confidential' } }, null, 2)}\n`
  );
  await refresh(request);
}

async function switchOff(request) {
  if (savedModel !== null) fs.writeFileSync(CLEARED_MODEL, savedModel);
  if (savedRouting !== null) fs.writeFileSync(ROUTING_FILE, savedRouting);
  else if (fs.existsSync(ROUTING_FILE)) fs.unlinkSync(ROUTING_FILE);
  savedModel = null;
  savedRouting = null;
  await refresh(request);
}

defineWalkthrough({
  name: 'model-routing-automatic',
  title: '"Automatic" picks a cleared model for each message',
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

    // 1 · "Automatic" is the first entry of the model picker.
    await page.goto('/apps/chat');
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(1, 'Choose Automatic in the model picker');
    // The picker button is named by the model it shows; its title says what it does.
    // A language switch or the model list arriving can re-render the composer and close
    // the menu: open it again until it stays open with Automatic first.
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
    await d.point(automatic);
    await d.pause();
    await d.shot({
      slug: '01-picker',
      title: 'Automatic in the model picker',
      description:
        'The model picker lists "Automatic" first, with its description and the note that only models cleared for the chat answer.'
    });
    await d.click(automatic);

    // 2 · A harmless message: the everyday model answers; the chip stays as it always is.
    await d.step(2, 'A harmless message runs on the everyday model');
    await d.type(input, MESSAGES[look.language].hello);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const firstChip = page.getByTestId('answer-basis-chip').filter({ visible: true }).last();
    await expect(firstChip).toBeVisible({
      timeout: 30_000
    });
    await page.mouse.move(5, 5);
    await d.point(firstChip);
    await d.pause();
    await d.shot({
      slug: '02-everyday',
      title: 'The everyday model answers',
      description:
        'The chip under the answer looks as with any model: AI-generated and the basis. Which model answered is in About this answer.'
    });

    // 3 · An IBAN makes the chat confidential: the cleared model answers, and the
    // header shows the level.
    await d.step(3, 'Bank details move the chat to a cleared model');
    await d.type(input, MESSAGES[look.language].iban);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const badge = page.getByTestId('chat-level-badge').filter({ visible: true });
    await expect(badge).toBeVisible({ timeout: 30_000 });
    const chips = page.getByTestId('answer-basis-chip').filter({ visible: true });
    await expect(chips).toHaveCount(2);
    await page.mouse.move(5, 5);
    await d.point(badge);
    await d.pause();
    await d.shot({
      slug: '03-confidential',
      title: 'The chat is confidential',
      description:
        'The header shows a lock with "Confidential"; the second answer came from the model cleared for it.'
    });

    // 4 · About this answer says why.
    await d.step(4, 'About this answer says why');
    await d.click(chips.last());
    const reason = page.getByTestId('answer-basis-routing').filter({ visible: true });
    await expect(reason).toBeVisible();
    await d.point(reason);
    await d.pause();
    await d.shot({
      slug: '04-reason',
      title: 'Why this model',
      description:
        'The Model section: Automatic chose the cleared model, because the chat holds an IBAN.'
    });
  }
});
