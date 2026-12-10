// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { USER, defineWalkthrough } from './kit.js';

/**
 * The example walkthrough: a user signs in, opens the Chat app from the apps
 * page, asks a question and gets the answer. The model is the local stub of
 * the end-to-end stack (`tests/config/e2e-llm-stub.mjs`), which answers
 * `E2E reply to: <message> (turn N)`, so no model key is needed.
 *
 * Copy this file to start a journey of your own (`docs/walkthroughs.md`). It is
 * played in every look the kit has, to show them; a journey of your own needs
 * the looks its change touches.
 */

/** The question of the journey, in the language of the look. */
const QUESTIONS = {
  en: 'What can you help me with?',
  de: 'Wobei kannst du mir helfen?'
};

/** The visible copy of a text: the chat also holds a hidden one for screen readers. */
const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

defineWalkthrough({
  name: 'chat-with-an-app',
  title: 'Chat with an app',
  looks: ['phone', 'dark', 'de'],
  // The journey shows the sign-in itself.
  user: null,
  // The chat it starts would show under "Recents" in the next look's screens.
  cleanup: async ({ request }) => {
    const response = await request.get('/api/chats');
    // Not signed in: the play stopped before the sign-in, so it started no chat.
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

    // 1 · Sign in. The sign-in page is a static page with texts of its own
    // (client/src/auth-gate/), so its fields are found by their ids.
    await page.goto('/login?returnUrl=%2Fapps');
    const username = page.locator('#ag-username');
    const password = page.locator('#ag-password');
    await expect(username).toBeVisible();
    await d.step(1, 'Sign in with your account');
    await d.type(username, USER.username);
    await d.type(password, USER.password);
    await d.pause(800);
    await d.shot({
      slug: '01-sign-in',
      title: 'Sign in',
      description:
        'The sign-in page with the user name and password of the demo user filled in, before "Sign In" is pressed.'
    });
    await d.click(page.locator('#ag-submit-btn'));

    // 2 · The apps page.
    await expect(page).toHaveURL(/\/apps$/);
    const main = page.getByRole('main');
    const chatApp = main.getByRole('button', { name: 'Chat', exact: true });
    await expect(chatApp).toBeVisible();
    await d.step(2, 'The apps page lists the apps you may use');
    await d.point(chatApp);
    await d.pause();
    await d.shot({
      slug: '02-apps-page',
      title: 'The apps page',
      description:
        'After the sign-in the user lands on the apps page: a search field, the categories and a card per app, "Chat" first.'
    });

    // 3 · Open the Chat app. A message sent before the chat has picked its
    // model is shown but never reaches the server. The chat keeps the picked
    // model in sessionStorage (useAppSettings.js, "Save settings when they
    // change"), which is the one sign that it is there: the model selector shows
    // nothing when the app has a single model.
    await d.step(3, 'Open the Chat app');
    await d.click(chatApp);
    await expect(page).toHaveURL(/\/apps\/chat$/);
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeVisible();
    await expect(input).toBeEditable();
    await d.pause();
    await d.shot({
      slug: '03-chat-app',
      title: 'The Chat app',
      description:
        'The Chat app opens with an empty conversation and the message field at the bottom; the model is the stub of the test stack.'
    });

    // 4 · Ask a question.
    await d.step(4, 'Ask a question');
    await d.type(input, question);
    await expect(input).toHaveValue(question);
    await d.pause(800);
    await d.shot({
      slug: '04-question',
      title: 'A question in the message field',
      description: `The question "${question}" is typed into the message field, ready to send.`
    });
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));

    // 5 · The answer.
    await expect(shown(page, question)).toBeVisible();
    const answer = shown(page, `E2E reply to: ${question} (turn 1)`);
    await expect(answer).toBeVisible({ timeout: 30_000 });
    await d.step(5, 'The answer appears below your question');
    await d.point(answer);
    await d.pause();
    await d.shot({
      slug: '05-answer',
      title: 'The answer',
      description:
        'The question on the right and, below it, the answer the model streamed back, with the "AI" mark and the basis of the answer.'
    });
  }
});
