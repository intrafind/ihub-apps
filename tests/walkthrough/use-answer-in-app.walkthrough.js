// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { USER, defineWalkthrough } from './kit.js';

/**
 * "Use in app…" on an answer: a user asks the Chat app, then hands its answer
 * to the File Analyzer. The new chat starts with the answer attached as a
 * Markdown file, and the attachment says which app and chat it comes from, in
 * the composer and on the sent message. The model is the local stub of the
 * end-to-end stack (`E2E reply to: <message> (turn N)`).
 */

const QUESTIONS = {
  en: 'List the open risks of the supplier project',
  de: 'Liste die offenen Risiken des Lieferantenprojekts auf'
};
/** The app that gets the answer, as the picker names it. */
const TARGETS = {
  en: 'File Analyzer',
  de: 'Dateianalyse'
};
const FOLLOW_UPS = {
  en: 'Turn this into a short risk table',
  de: 'Mach daraus eine kurze Risikotabelle'
};

/** The visible copy of a text: the chat also holds a hidden one for screen readers. */
const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

/** Wait until an app's chat has picked its model (see chat-with-an-app.walkthrough.js). */
async function modelPicked(page, appId) {
  await page.waitForFunction(id => {
    const saved = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
    return Boolean(saved && JSON.parse(saved).selectedModel);
  }, appId);
}

defineWalkthrough({
  name: 'use-answer-in-app',
  title: 'Use an answer in another app',
  looks: ['de'],
  user: USER,
  // The chats it starts would show under "Recents" in the next look's screens.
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
    const followUp = FOLLOW_UPS[look.language];

    // 1 · An answer in the Chat app.
    await page.goto('/apps/chat');
    await modelPicked(page, 'chat');
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(1, 'Ask a question in one app');
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const answerText = `E2E reply to: ${question} (turn 1)`;
    await expect(shown(page, answerText)).toBeVisible({ timeout: 30_000 });

    // 2 · "Use in app…" in the answer's "More actions" menu.
    await d.step(2, 'Open "More actions" under the answer');
    const more = page.getByTestId('answer-more').last();
    await d.click(more);
    const useInApp = page.getByRole('menuitem', { name: t('chatMessage.useInApp') });
    await expect(useInApp).toBeVisible();
    await d.point(useInApp);
    await d.pause();
    await d.shot({
      slug: '01-answer-menu',
      title: 'Use in app… under an answer',
      description:
        'The "More actions" menu of the answer has a new item "Use in app…", next to "Download message" and "Delete message".'
    });

    // 3 · The app picker lists the apps that take a Markdown file.
    await d.step(3, 'Pick the app that works on the answer');
    await d.click(useInApp);
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(t('useInApp.subtitleAnswer'))).toBeVisible();
    const targetName = TARGETS[look.language];
    const target = dialog.getByTestId('use-in-app-option').filter({ hasText: targetName });
    await expect(target).toBeVisible();
    await d.type(dialog.getByRole('searchbox'), targetName.slice(0, 5));
    await d.pause();
    await d.shot({
      slug: '02-app-picker',
      title: 'The app picker',
      description:
        'The picker says that the answer is attached as a file that names its app and chat, and lists the apps that take it.'
    });
    await d.click(target);

    // 4 · The new chat starts with the answer attached; the chip says where it comes from.
    await expect(page).toHaveURL(/\/apps\/file-analysis$/);
    const origin = page.getByTestId('attached-file-origin').filter({ visible: true }).first();
    await expect(origin).toBeVisible({ timeout: 30_000 });
    await expect(origin).toContainText('Chat');
    await expect(
      page.getByTestId('attached-file-stored').filter({ visible: true }).first()
    ).toBeVisible();
    await d.step(4, 'The answer is attached, with where it comes from');
    await d.point(origin);
    await d.pause();
    await d.shot({
      slug: '03-attached-answer',
      title: 'The answer attached in the other app',
      description:
        'The File Analyzer opens a new chat with the answer as a Markdown file in the composer; under its name the chip says "Answer from Chat", the chat and the time.'
    });

    // 5 · Send: the message's attachment card keeps the origin.
    await modelPicked(page, 'file-analysis');
    const nextInput = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(nextInput).toBeEditable();
    await d.step(5, 'Continue the work in the other app');
    await d.type(nextInput, followUp);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const card = page.getByTestId('message-attachment-origin').filter({ visible: true }).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(shown(page, 'E2E reply to:')).toBeVisible({ timeout: 30_000 });
    // The stub answers with the whole prompt, so the answer pushes the card out of view.
    await card.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '04-sent-with-origin',
      title: 'The sent message keeps the origin',
      description:
        'The sent message shows the answer file as an attachment card that names the app, the chat and the time it comes from; below it, the stub model echoes the prompt, which shows that the model reads the file with its origin header.'
    });
  }
});
