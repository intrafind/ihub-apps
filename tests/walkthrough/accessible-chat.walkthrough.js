// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The accessibility fixes of the chat (#4218): the message box with its
 * darker border and placeholder, and the rating dialog, now a named modal
 * dialog with a dark style, an inline error instead of a browser alert, and
 * Escape that returns the focus to the star.
 *
 * The model is the local stub of the end-to-end stack, which answers
 * `E2E reply to: <message> (turn N)`. Sending the feedback is made to fail
 * (the request to `/api/feedback` answers 503), so the inline error shows.
 */

/** The question of the journey, in the language of the look. */
const QUESTIONS = {
  en: 'Summarise our travel policy',
  de: 'Fasse unsere Reiserichtlinie zusammen'
};

/** The visible copy of a text: the chat also holds a hidden one for screen readers. */
const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

defineWalkthrough({
  name: 'accessible-chat',
  title: 'Chat: message box and rating dialog for every user',
  looks: ['dark', 'de'],
  // The chat it starts would show under "Recents" in the next look's screens.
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

    // 1 · The message box: the border and the placeholder now reach AA contrast.
    await page.goto('/apps/chat');
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(1, 'The message box has a clearly visible border and placeholder');
    await d.point(input);
    await d.pause();
    await d.shot({
      slug: '01-message-box',
      title: 'The message box',
      description:
        'The empty message box at the bottom of the Chat app: its border and its placeholder text are darker than before, so both are easy to see.'
    });

    // 2 · Ask a question and get the answer.
    await d.step(2, 'Ask a question');
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const answer = shown(page, `E2E reply to: ${question} (turn 1)`);
    await expect(answer).toBeVisible({ timeout: 30_000 });

    // 3 · Rate the answer: the rating dialog opens and takes the focus.
    await page.route('**/api/feedback', route =>
      route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        body: JSON.stringify({ title: 'Service Unavailable', status: 503 })
      })
    );
    await answer.hover();
    const star = page.getByRole('button', { name: t('starRating.rate_other', { count: 4 }) });
    await expect(star).toBeVisible();
    await d.step(3, 'Rate the answer: the rating dialog opens');
    await d.click(star);
    const dialog = page.getByRole('dialog', { name: t('feedback.ratingHeading') });
    await expect(dialog).toBeVisible();
    const comment = dialog.getByRole('textbox', { name: t('feedback.commentLabel') });
    await expect(comment).toBeFocused();
    await d.type(comment, look.language === 'de' ? 'Sehr hilfreich' : 'Very helpful');
    await d.pause();
    await d.shot({
      slug: '02-rating-dialog',
      title: 'The rating dialog',
      description:
        'The rating dialog over the chat, with four stars set and a comment typed. It follows the light or dark theme.'
    });

    // 4 · Sending fails: the error shows inside the dialog, not in a browser alert.
    await d.step(4, 'If sending fails, the error shows in the dialog');
    await d.click(dialog.getByRole('button', { name: t('feedback.sendFeedback') }));
    await expect(dialog.getByText(t('error.feedbackSubmission'))).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-rating-error',
      title: 'An error inside the dialog',
      description:
        'Sending the feedback failed: the error is shown in red under the comment, and the dialog stays open so the comment is not lost.'
    });

    // 5 · Escape asks before it throws the comment away, then closes and
    // returns the focus to the star.
    await d.step(5, 'Escape closes the dialog and returns to the star');
    await page.keyboard.press('Escape');
    const discard = page.getByRole('alertdialog');
    await expect(discard).toBeVisible();
    await d.click(discard.getByRole('button', { name: t('common.discardDialog.discard') }));
    await expect(dialog).toBeHidden();
    await expect(star).toBeFocused();
    await d.pause();
  }
});
