// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { USER, defineWalkthrough } from './kit.js';

/**
 * The answer patterns of the IntraFind look (#4224, #4225), behind the internal
 * switch `features.intrafindLook` (on in the walkthrough stack): the answer
 * header and its toolbar, thumbs up and thumbs down with a comment, the one
 * command menu for "/" and "+", and the chat header's menu.
 *
 * Citation chips are not shown: the model stub of the test stack writes no
 * citations (tests/config/e2e-llm-stub.mjs).
 */

const QUESTIONS = {
  en: 'What can you help me with?',
  de: 'Wobei kannst du mir helfen?'
};

const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

defineWalkthrough({
  name: 'answer-patterns',
  title: 'Answers, feedback and the command menu',
  looks: ['dark', 'de', 'phone'],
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

    // 1 · Ask a question.
    await page.goto('/apps/chat');
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(1, 'Ask a question');
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));

    // 2 · The answer: its header and its toolbar.
    await expect(shown(page, `E2E reply to: ${question} (turn 1)`)).toBeVisible({
      timeout: 30_000
    });
    const header = page.getByTestId('answer-header').filter({ visible: true }).last();
    const toolbar = page
      .getByRole('toolbar', { name: t('chatMessage.toolbar.label') })
      .filter({ visible: true })
      .last();
    await expect(header).toBeVisible();
    await expect(toolbar).toBeVisible();
    await page.mouse.move(5, 5);
    await d.step(2, 'The answer says it is AI-generated; its toolbar stays visible');
    await d.point(header);
    await d.pause();
    await d.shot({
      slug: '01-answer',
      title: 'The answer with its header and toolbar',
      description:
        'The question in a tinted bubble on the right. Above the answer: the app, "AI-generated" and what it is based on. Under it the toolbar: copy, thumbs up, thumbs down, read aloud where offered, and more actions.'
    });

    // 3 · Thumbs up.
    const up = toolbar.getByRole('button', { name: t('feedback.helpful'), exact: true });
    await d.step(3, 'Thumbs up records your feedback at once');
    await d.click(up);
    await expect(up).toHaveAttribute('aria-pressed', 'true');
    await d.pause();
    await d.shot({
      slug: '02-thumbs-up',
      title: 'Thumbs up',
      description: 'The thumbs-up button is pressed; the feedback was recorded without a dialog.'
    });

    // 4 · Thumbs down with a comment.
    const down = toolbar.getByRole('button', { name: t('feedback.notHelpful'), exact: true });
    await d.step(4, 'Thumbs down asks what went wrong');
    await d.click(down);
    const popover = page.getByRole('dialog', { name: t('feedback.whatWentWrong') });
    await expect(popover).toBeVisible();
    await d.type(
      popover.getByRole('textbox'),
      look.language === 'de' ? 'Die Antwort ist zu allgemein.' : 'The answer is too general.'
    );
    await d.pause();
    await d.shot({
      slug: '03-thumbs-down',
      title: 'Thumbs down with a comment',
      description:
        'A small panel under thumbs down asks "What went wrong?", with an optional comment and Send and Cancel.'
    });
    await d.click(popover.getByRole('button', { name: t('feedback.send') }));
    await expect(popover).toBeHidden();
    await expect(down).toHaveAttribute('data-recorded', 'true');

    // 5 · "/" opens the command menu.
    await d.step(5, 'Type / to use a prompt or a skill');
    await input.click();
    await page.keyboard.press('/');
    const menu = page.getByTestId('command-menu');
    await expect(menu).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-slash-menu',
      title: 'The command menu from "/"',
      description:
        'Typing "/" in the empty message field opens the command menu with a filter line and its sections; the first prompt is active.'
    });
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();

    // 6 · "+" opens the same menu.
    await d.step(6, 'The + button opens the same menu');
    await d.click(page.getByRole('button', { name: t('commandMenu.label') }));
    await expect(menu).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '05-plus-menu',
      title: 'The command menu from "+"',
      description:
        'The same menu, opened with "+": attach, tools and integrations, prompts and skills, each a section.'
    });
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();

    // 7 · The chat header's menu.
    await d.step(7, 'The chat header keeps the rest in one menu');
    await d.click(page.getByRole('button', { name: t('chatHeader.more') }));
    await expect(page.getByRole('menu', { name: t('chatHeader.more') })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '06-chat-menu',
      title: 'The chat header menu',
      description:
        'The chat header shows the chat title, Share and Sources; "More chat actions" lists new chat, export, settings and the other actions.'
    });
    await page.keyboard.press('Escape');
  }
});
