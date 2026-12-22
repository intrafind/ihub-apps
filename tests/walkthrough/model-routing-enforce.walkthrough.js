// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Enforce mode (`concepts/auto-model-routing-2026-12/`, step 6): a message with an
 * IBAN sent with a model picked by hand that is not cleared for confidential data
 * is not sent; the dialog says why and offers the ways out. One click answers with
 * the approved model; in a new chat an expert sends anyway, with a reason.
 *
 * Routing is switched on the way an admin does it: `modelRouting.json` in enforce
 * mode with the admins as experts, and a clearance on the stub model with tools,
 * then a cache refresh. Both are put back afterwards.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONTENTS = path.join(ROOT, 'contents-e2e-walkthrough');
const ROUTING_FILE = path.join(CONTENTS, 'config', 'modelRouting.json');
const DEFAULT_ROUTING = path.join(ROOT, 'server', 'defaults', 'config', 'modelRouting.json');
const CLEARED_MODEL = path.join(CONTENTS, 'models', 'e2e-stub-tools.json');

const MESSAGES = {
  en: {
    iban: 'Please pay the invoice to DE02 1203 0000 0000 2020 51.',
    reason: 'Test account of our sandbox bank'
  },
  de: {
    iban: 'Bitte überweise die Rechnung an DE02 1203 0000 0000 2020 51.',
    reason: 'Testkonto unserer Sandbox-Bank'
  }
};

let savedRouting = null;
let savedModel = null;

async function refresh(request) {
  const response = await request.post('/api/admin/cache/_refresh');
  if (!response.ok()) throw new Error(`Refreshing the config failed: HTTP ${response.status()}`);
}

/** Enforce mode for every app, and the stub model with tools cleared for confidential data. */
async function switchOn(request) {
  savedRouting = fs.existsSync(ROUTING_FILE) ? fs.readFileSync(ROUTING_FILE, 'utf8') : null;
  savedModel = fs.readFileSync(CLEARED_MODEL, 'utf8');
  const routing = JSON.parse(fs.readFileSync(DEFAULT_ROUTING, 'utf8'));
  fs.writeFileSync(
    ROUTING_FILE,
    `${JSON.stringify({ ...routing, mode: 'enforce', override: { groups: ['admins'] } }, null, 2)}\n`
  );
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
  name: 'model-routing-enforce',
  title: 'A model picked by hand must be approved for the chat',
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
    const send = () => page.getByRole('button', { name: t('common.send'), exact: true });
    const dialog = page.getByTestId('model-clearance-dialog');
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    const text = MESSAGES[look.language].iban;
    // The language and the model list arriving can re-render the composer and
    // drop what was typed: type until the text stays.
    const typeMessage = async () => {
      await page.waitForLoadState('networkidle');
      await expect(async () => {
        if ((await input.inputValue()) !== text) {
          await input.fill('');
          await d.type(input, text);
        }
        await expect(input).toHaveValue(text, { timeout: 1_000 });
      }).toPass({ timeout: 20_000 });
    };

    // 1 · Bank details with the everyday model: nothing is sent, the dialog says why.
    await page.goto('/apps/chat');
    await expect(input).toBeEditable();
    await d.step(1, 'Bank details with a model that is not approved');
    await typeMessage();
    await d.click(send());
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await d.point(dialog.getByTestId('model-clearance-use-model').first());
    await d.pause();
    await d.shot({
      slug: '01-blocked',
      title: 'The model is not approved',
      description:
        'Nothing was sent. The dialog says the chat counts as Confidential because it holds an IBAN, and offers the approved model, Mask and edit, and Send anyway.'
    });

    // 2 · One click: the approved model answers, and the picker shows it.
    await d.step(2, 'Answer with the approved model');
    await d.click(dialog.getByTestId('model-clearance-use-model').first());
    await expect(dialog).toBeHidden();
    const chip = page.getByTestId('answer-basis-chip').filter({ visible: true }).last();
    await expect(chip).toBeVisible({ timeout: 30_000 });
    await page.mouse.move(5, 5);
    await d.point(chip);
    await d.pause();
    await d.shot({
      slug: '02-approved',
      title: 'The approved model answers',
      description:
        'The message was sent again to the model approved for confidential data, and the model picker shows it.'
    });

    // 3 · A new chat with the everyday model: an expert sends anyway, with a reason.
    await d.step(3, 'An expert sends anyway, with a reason');
    await page.goto('/apps/chat');
    await expect(input).toBeEditable();
    // A new chat starts on the everyday model again.
    await typeMessage();
    await d.click(send());
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const reason = dialog.getByTestId('model-clearance-reason');
    await d.type(reason, MESSAGES[look.language].reason);
    const anyway = dialog.getByTestId('model-clearance-send-anyway');
    await d.point(anyway);
    await d.pause();
    await d.shot({
      slug: '03-anyway',
      title: 'Send anyway',
      description:
        'Members of the expert groups may send to the model anyway. The reason is stored with the message and the audit log records it.'
    });
    await d.click(anyway);
    await expect(dialog).toBeHidden();
    await expect(
      page.getByTestId('answer-basis-chip').filter({ visible: true }).last()
    ).toBeVisible({ timeout: 30_000 });
  }
});
