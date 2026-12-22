// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { USER, defineWalkthrough } from './kit.js';

/**
 * What fills a chat's context (#4486) and the tokens the chat has used: after
 * an answer, the ring next to the model opens a panel with the app's
 * instructions, the tools, the conversation and the tool results, the room
 * kept for the answer, what is still free, and the chat's tokens. The model is the e2e stub; cleanup deletes the chat.
 */

const QUESTIONS = {
  en: 'What can you help me with?',
  de: 'Wobei kannst du mir helfen?'
};

const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

defineWalkthrough({
  name: 'chat-context-panel',
  title: 'See what fills a chat’s context and what the chat used',
  looks: ['phone', 'dark', 'de'],
  video: false,
  user: USER,
  cleanup: async ({ request }) => {
    const response = await request.get('/api/chats');
    if (response.status() === 401) return;
    if (!response.ok()) throw new Error(`Listing the chats failed: HTTP ${response.status()}`);
    const { items } = await response.json();
    for (const chat of items) {
      const deleted = await request.delete(`/api/chats/${chat.id}`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const question = QUESTIONS[look.language];
    await page.goto('/apps/chat');
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    // The page re-renders once while its language settles: type after that.
    await d.pause(1000);
    await d.type(input, question);
    await expect(input).toHaveValue(question);
    const send = page.getByRole('button', { name: t('common.send'), exact: true });
    await send.click();
    await expect(shown(page, `E2E reply to: ${question} (turn 1)`)).toBeVisible({
      timeout: 30_000
    });

    await d.step(1, 'Select the ring to see what fills the context and what the chat used');
    const counter = page.getByTestId('context-usage-button').filter({ visible: true }).first();
    await expect(counter).toBeVisible();
    await d.click(counter);
    const panel = page.getByTestId('context-usage-panel').filter({ visible: true }).first();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(t('chat.contextPanel.conversation'));
    await expect(panel.getByTestId('chat-tokens-total')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-context-panel',
      title: 'What fills the context, and the tokens of the chat',
      description:
        'The panel above the ring lists the instructions, the tools, the conversation and the tool results, the room kept for the answer and what is still free. Below, "Used in this chat" gives the input and output tokens so far.'
    });
  }
});
