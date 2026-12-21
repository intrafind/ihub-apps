// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Every answer names the model that wrote it (`concepts/auto-model-routing-2026-12/`, PR 2),
 * in "About this answer". The chip under the answer stays for the AI statement and where the
 * answer comes from, so it does not grow. It shows with or without automatic model routing,
 * and stays after a reload.
 */

const QUESTIONS = { en: 'Which model wrote this?', de: 'Welches Modell hat das geschrieben?' };

defineWalkthrough({
  name: 'answer-model-name',
  title: 'Every answer names the model that wrote it',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const response = await request.get('/api/chats');
    if (response.status() === 401) return;
    if (!response.ok()) throw new Error(`Listing the chats failed: HTTP ${response.status()}`);
    const { items } = await response.json();
    const deletions = await Promise.all(items.map(chat => request.delete(`/api/chats/${chat.id}`)));
    const failed = deletions.find(deleted => !deleted.ok() && deleted.status() !== 404);
    if (failed) throw new Error(`Deleting a chat failed: HTTP ${failed.status()}`);
  },
  journey: async ({ page, d, look, t }) => {
    // 1 · Ask; the chip under the answer stays short: AI-generated and the basis.
    await page.goto('/apps/chat');
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(1, 'The chip under the answer stays short');
    await d.type(input, QUESTIONS[look.language]);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));

    const chip = page.getByTestId('answer-basis-chip').filter({ visible: true }).last();
    await expect(chip).toBeVisible({ timeout: 30_000 });
    await page.mouse.move(5, 5);
    await d.point(chip);
    await d.pause();
    await d.shot({
      slug: '01-chip',
      title: 'The chip under the answer',
      description:
        'The chip reads "AI-generated · Model knowledge": what made the answer and where it comes from, no model name.'
    });

    // 2 · "About this answer" names it too: in its details when the answer has
    // them (as here), else in a "Model" section of its own.
    await d.step(2, 'About this answer says which model wrote it');
    await d.click(chip);
    const model = page.getByTestId('provenance-model').filter({ visible: true }).last();
    await expect(model).toBeVisible();
    await expect(page.getByTestId('answer-basis-model')).toHaveCount(0);
    await d.point(model);
    await d.pause();
    await d.shot({
      slug: '02-popover',
      title: 'The model in About this answer',
      description:
        "The popover's details name the model with its id; the model is named once, not in a second section."
    });

    // 3 · After a reload the stored answer still names its model.
    await d.step(3, 'A reopened chat still names the model');
    await page.keyboard.press('Escape');
    await page.reload();
    const stored = page.getByTestId('answer-basis-chip').filter({ visible: true }).last();
    await expect(stored).toBeVisible({ timeout: 30_000 });
    await d.click(stored);
    const storedModel = page.getByTestId('provenance-model').filter({ visible: true }).last();
    await expect(storedModel).toBeVisible();
    await d.point(storedModel);
    await d.pause();
    await d.shot({
      slug: '03-reopened',
      title: 'After a reload',
      description: 'The same answer, read back from the chat history, still names the model.'
    });
  }
});
