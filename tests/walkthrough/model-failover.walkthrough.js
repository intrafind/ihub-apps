// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * When a model is busy or down (#4516, concept `concepts/auto-model-routing-2026-12/`,
 * "When a model is busy or down"): the chat offers the model the admin set up to take
 * over, and answers with it on a click (`ask`, the default). The person ticks "Every
 * time in this chat", so the next failover of the chat switches on its own, and About
 * this answer says why another model answered.
 *
 * Set up the way an admin does it: the stub model gets a failover list, and
 * `modelRouting.json` a failover mode; both are put back afterwards. The stub
 * answers `e2e-busy:<model>` with HTTP 503 for that model only.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONTENTS = path.join(ROOT, 'contents-e2e-walkthrough');
const ROUTING_FILE = path.join(CONTENTS, 'config', 'modelRouting.json');
const DEFAULT_ROUTING = path.join(ROOT, 'server', 'defaults', 'config', 'modelRouting.json');
const BUSY_MODEL = path.join(CONTENTS, 'models', 'e2e-stub.json');
const TOOLS_MODEL = path.join(CONTENTS, 'models', 'e2e-stub-tools.json');

const BUSY = 'e2e-busy:e2e-stub-model';
const MESSAGES = {
  en: { first: `Draft the agenda for Monday. ${BUSY}`, second: `And for Tuesday? ${BUSY}` },
  de: { first: `Entwirf die Agenda für Montag. ${BUSY}`, second: `Und für Dienstag? ${BUSY}` }
};

let savedRouting = null;
let savedModel = null;

async function refresh(request) {
  const response = await request.post('/api/admin/cache/_refresh');
  if (!response.ok()) throw new Error(`Refreshing the config failed: HTTP ${response.status()}`);
}

/** The failover mode in `modelRouting.json` (routing itself stays off). */
async function setMode(request, mode) {
  const routing = JSON.parse(fs.readFileSync(DEFAULT_ROUTING, 'utf8'));
  fs.writeFileSync(
    ROUTING_FILE,
    `${JSON.stringify({ ...routing, failover: { mode } }, null, 2)}\n`
  );
  await refresh(request);
}

/** The stub model may hand over to the stub model with tools. */
async function switchOn(request) {
  savedRouting = fs.existsSync(ROUTING_FILE) ? fs.readFileSync(ROUTING_FILE, 'utf8') : null;
  savedModel = fs.readFileSync(BUSY_MODEL, 'utf8');
  const model = JSON.parse(savedModel);
  fs.writeFileSync(
    BUSY_MODEL,
    `${JSON.stringify({ ...model, failover: { models: ['e2e-stub-tools'] } }, null, 2)}\n`
  );
  await setMode(request, 'ask');
}

async function switchOff(request) {
  if (savedModel !== null) fs.writeFileSync(BUSY_MODEL, savedModel);
  if (savedRouting !== null) fs.writeFileSync(ROUTING_FILE, savedRouting);
  else if (fs.existsSync(ROUTING_FILE)) fs.unlinkSync(ROUTING_FILE);
  savedModel = null;
  savedRouting = null;
  await refresh(request);
}

const nameOf = (file, language) => {
  const { name } = JSON.parse(fs.readFileSync(file, 'utf8'));
  return name[language] || name.en;
};

defineWalkthrough({
  name: 'model-failover',
  title: 'Another model answers when one is busy',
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
    const busyName = nameOf(BUSY_MODEL, look.language);
    const toolsName = nameOf(TOOLS_MODEL, look.language);

    // 1 · The chosen model is busy: the chat offers the model set up to take over.
    await page.goto('/apps/chat');
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    // The models and the app load once more after the config refresh above; a message
    // sent before that is dropped with the chat it started.
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    await d.step(1, 'The model is busy: the chat offers another one');
    await d.type(input, MESSAGES[look.language].first);
    // The composer can be drawn again once after load (the config refresh above), which
    // empties it: type again and send then.
    await expect(async () => {
      if ((await input.inputValue()) !== MESSAGES[look.language].first) {
        await input.fill(MESSAGES[look.language].first);
      }
      await page
        .getByRole('button', { name: t('common.send'), exact: true })
        .click({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    const offer = page.getByTestId('failover-offer').filter({ visible: true });
    await expect(offer).toBeVisible({ timeout: 30_000 });
    await expect(offer).toContainText(toolsName);
    await page.mouse.move(5, 5);
    await d.point(offer);
    await d.pause();
    await d.shot({
      slug: '01-offer',
      title: 'The model is busy',
      description: `Under the failed answer: ${busyName} is busy, ${toolsName} can answer instead, with "Answer with …", "Try again" and "Every time in this chat".`
    });

    // 2 · Every time in this chat, and answer with the other model.
    await d.step(2, 'Answer with the other model, every time in this chat');
    await d.click(offer.getByTestId('failover-always'));
    await expect(offer.getByTestId('failover-always')).toBeChecked();
    await d.click(offer.getByTestId('failover-accept'));
    await expect(offer).toHaveCount(0, { timeout: 30_000 });
    const chips = page.getByTestId('answer-basis-chip').filter({ visible: true });
    await expect(chips).toHaveCount(1, { timeout: 30_000 });
    await page.mouse.move(5, 5);
    await d.point(chips.last());
    await d.pause();
    await d.shot({
      slug: '02-answered',
      title: 'The other model answers',
      description: `The question was sent again and ${toolsName} answered; the model picker now shows it. Later failovers in this chat happen on their own.`
    });

    // 3 · The admin's mode is still "ask": the chat's choice switches on its own.
    await d.step(3, 'Switched on its own in this chat, and About this answer says why');
    const picker = page
      .getByTitle(t('appConfig.selectModel'), { exact: true })
      .filter({ visible: true })
      .first();
    const menu = page.getByRole('menu', { name: t('appConfig.selectModel') });
    const busyItem = menu
      .getByRole('menuitem')
      .filter({ hasText: busyName })
      .filter({ hasNotText: toolsName });
    await expect(async () => {
      if (!(await menu.isVisible())) await d.click(picker);
      await expect(busyItem).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await d.click(busyItem);
    await d.type(input, MESSAGES[look.language].second);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    await expect(chips).toHaveCount(2, { timeout: 30_000 });
    await expect(offer).toHaveCount(0);
    await d.click(chips.last());
    const reason = page.getByTestId('answer-basis-failover').filter({ visible: true });
    await expect(reason).toBeVisible();
    await expect(reason).toContainText(busyName);
    await d.point(reason);
    await d.pause();
    await d.shot({
      slug: '03-reason',
      title: 'Why another model answered',
      description: `No offer this time: as chosen for this chat, ${toolsName} answered on its own. About this answer: ${toolsName} answered because ${busyName} was busy.`
    });
  }
});
