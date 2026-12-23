// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { TINY_ENTITY_SETTINGS, writeTinyEntityModel } from '../fixtures/tiny-entity-model.mjs';

/**
 * The browser check finds names and addresses (#4437, level 2): an admin
 * offers an entity model to browsers and ticks it in a guardrail; a person
 * types a name and an address and sees both under the field; Send masked
 * replaces them before anything leaves the browser.
 *
 * The journey downloads nothing: the model is the tiny one of the tests
 * (`tests/fixtures/tiny-entity-model.mjs`), a real ONNX model that knows a
 * handful of words. It runs in the browser on the runtime a real one uses.
 */

const GUARDRAIL_ID = 'walkthrough-browser-model';
const MODEL_ID = 'walkthrough-names';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** The contents directory of the stack (`playwright.walkthrough.config.js`). */
const MODEL_DIR = path.join(ROOT, 'contents-e2e-walkthrough/data/entity-models', MODEL_ID);

const QUESTIONS = {
  en: { text: 'Please send the contract to Anna Berg, 12 Baker Street.', name: 'Anna Berg' },
  de: { text: 'Bitte schick den Vertrag an Jörg Müller, Hauptstraße 12.', name: 'Jörg Müller' }
};

const model = {
  id: MODEL_ID,
  modelId: MODEL_ID,
  modelType: 'entities',
  provider: 'onnx',
  name: { en: 'Small names model', de: 'Kleines Namensmodell' },
  description: {
    en: 'Finds names and addresses. Small enough for browsers.',
    de: 'Findet Namen und Adressen. Klein genug für Browser.'
  },
  enabled: true,
  entities: TINY_ENTITY_SETTINGS
};

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Names and addresses', de: 'Namen und Adressen' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'entities', model: MODEL_ID, kinds: ['name', 'address'] }],
  action: 'warn',
  message: {
    en: 'Personal data should not be sent to an AI model.',
    de: 'Persönliche Daten sollten nicht an ein KI-Modell gesendet werden.'
  },
  appliesTo: { platform: true },
  browser: { enabled: true, mode: 'active', model: true }
};

async function put(request, collection, item) {
  const existing = await request.get(`/api/admin/${collection}/${item.id}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/${collection}/${item.id}`, { data: item })
    : await request.post(`/api/admin/${collection}`, { data: item });
  if (!response.ok()) {
    throw new Error(`Saving ${collection}/${item.id} failed: HTTP ${response.status()}`);
  }
}

async function setFeature(request, on) {
  const response = await request.put('/api/admin/features', {
    data: { guardrailBrowserModel: on }
  });
  if (!response.ok()) throw new Error(`Switching the feature failed: HTTP ${response.status()}`);
}

async function openChat(page, t) {
  await page.goto('/apps/chat');
  await page.waitForFunction(() => {
    const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
    return Boolean(saved && JSON.parse(saved).selectedModel);
  });
  // The page renders again once the user's language and the app settle;
  // text typed before that is lost.
  await page.waitForLoadState('networkidle');
  const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
  await expect(input).toBeEditable();
  return input;
}

defineWalkthrough({
  name: 'guardrail-browser-model',
  title: 'The browser finds names and addresses while a message is typed',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await setFeature(request, false);
    // The guardrail first: a model a guardrail reads with is not deleted.
    for (const url of [`guardrails/${GUARDRAIL_ID}`, `models/${MODEL_ID}`]) {
      const removed = await request.delete(`/api/admin/${url}`);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting ${url} failed: HTTP ${removed.status()}`);
      }
    }
    const response = await request.get('/api/chats');
    if (!response.ok()) return;
    const { items } = await response.json();
    for (const chat of items) await request.delete(`/api/chats/${chat.id}`);
  },
  journey: async ({ page, d, look, t }) => {
    const question = QUESTIONS[look.language];
    // A runner with two cores counts as a weak device, which skips the model.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
      Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
    });
    await writeTinyEntityModel(MODEL_DIR);
    await setFeature(page.request, true);
    await put(page.request, 'models', model);
    await put(page.request, 'guardrails', guardrail);

    // 1 · The model: offered to browsers on its own page.
    await page.goto(`/admin/models/${MODEL_ID}`);
    const offered = page.getByTestId('entity-model-browser');
    await expect(offered).toBeChecked();
    await offered.scrollIntoViewIfNeeded();
    await d.step(1, 'Offer a small entity model to browsers');
    await d.point(offered);
    await d.pause();
    await d.shot({
      slug: '01-model',
      title: 'An entity model offered to browsers',
      description:
        'On the page of an entity model, "Also offer it to browsers" lets guardrails use it while a message is typed. The files may have 40 MB together.'
    });

    // 2 · The guardrail: the check in the browser uses the model.
    await page.goto(`/admin/guardrails/${GUARDRAIL_ID}`);
    const setting = page.getByTestId('guardrail-browser-model');
    await expect(setting.getByRole('checkbox')).toBeChecked();
    await expect(page.getByTestId('guardrail-browser-model-state')).toBeVisible();
    await setting.scrollIntoViewIfNeeded();
    await d.step(2, 'Use it for the check in the browser');
    await d.point(setting);
    await d.pause();
    await d.shot({
      slug: '02-guardrail',
      title: 'Names and addresses in the check in the browser',
      description:
        'In a guardrail, "Also find names and addresses in the browser" uses the model. The line below names the model browsers use, or says what is missing.'
    });

    // 3 · While typing: names and addresses count like an IBAN.
    const input = await openChat(page, t);
    await d.step(3, 'Type a message with a name and an address');
    await d.click(input);
    await d.type(input, question.text);
    const line = page.getByTestId('composer-guardrail-findings').filter({ visible: true }).first();
    await expect(line).toContainText(/1 Name/i);
    await expect(line).toContainText(/1 Ad/i);
    await d.point(line);
    await d.pause();
    await d.shot({
      slug: '03-found-while-typing',
      title: 'Found while typing',
      description:
        'The line under the message field says "Looks like: 1 name and 1 address". The model ran in the browser; no text has been sent yet.'
    });

    // 4 · Send masked: placeholders leave the browser, not the name.
    const sent = [];
    page.on('request', request => {
      if (request.method() === 'POST') sent.push(request.postData() || '');
    });
    await d.step(4, 'Send it masked');
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const masked = page.getByTestId('guardrail-send-masked');
    await expect(masked).toBeVisible();
    await d.click(masked);
    await expect(
      page
        .getByText(/\[NAME_1\], \[ADDRESS_1\]/)
        .filter({ visible: true })
        .first()
    ).toBeVisible();
    const answer = page
      .getByText(/E2E reply to: /)
      .filter({ hasText: question.name, visible: true })
      .first();
    await expect(answer).toBeVisible();
    expect(sent.some(body => body.includes('[NAME_1]'))).toBe(true);
    expect(sent.some(body => body.includes(question.name))).toBe(false);
    await d.point(answer);
    await d.pause();
    await d.shot({
      slug: '04-sent-masked',
      title: 'Sent masked, answered with the real values',
      description:
        'The model got [NAME_1] and [ADDRESS_1]. The test model repeats what it got; the answer shows the real values again, because this browser tab kept them.'
    });
  }
});
