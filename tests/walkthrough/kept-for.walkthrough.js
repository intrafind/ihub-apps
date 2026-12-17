// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * People see how long their chats are kept: a chat close to its deletion
 * shows the date in the chat history and in the chat itself, and Settings →
 * Usage says, in words, how long chats and files are kept.
 *
 * The admins group (the demo admin's) keeps its chats for 10 days, so a chat
 * started now is within the 14 days in which its date shows. The cleanup
 * deletes the chats and removes the group's retention.
 */

const GROUP = 'admins';
const QUESTION = { en: 'Draft the kickoff agenda', de: 'Entwirf die Kickoff-Agenda' };

/** The visible copy of a text: the chat also holds a hidden one for screen readers. */
const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

defineWalkthrough({
  name: 'kept-for',
  title: 'See when a chat is deleted',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const listed = await request.get('/api/chats');
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (listed.status() === 401) return;
    if (listed.ok()) {
      const { items } = await listed.json();
      for (const chat of items) {
        const deleted = await request.delete(`/api/chats/${chat.id}`);
        if (!deleted.ok() && deleted.status() !== 404) {
          throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
        }
      }
    }
    const restored = await request.put(`/api/admin/groups/${GROUP}`, {
      data: { retention: null }
    });
    if (!restored.ok()) throw new Error(`Restoring the group failed: HTTP ${restored.status()}`);
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const set = await page.request.put(`/api/admin/groups/${GROUP}`, {
      data: { retention: { keptChatsDays: 10 } }
    });
    expect(set.ok()).toBe(true);
    const question = QUESTION[look.language];

    // A chat of today: started and answered by the stub model of the test stack.
    await page.goto('/apps/chat');
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await input.fill(question);
    await page.getByRole('button', { name: t('common.send'), exact: true }).click();
    await expect(shown(page, `E2E reply to: ${question} (turn 1)`)).toBeVisible({
      timeout: 30_000
    });

    // 1 · The chat history shows the date of a chat that is deleted soon.
    await page.goto('/chats');
    const date = page.getByTestId('chat-deletes-at').first();
    await expect(date).toBeVisible();
    await d.step(1, 'A chat deleted soon shows its date');
    await d.point(date);
    await d.pause();
    await d.shot({
      slug: '01-history-date',
      title: 'Deleted on, in the chat history',
      description:
        'Chats: a chat within 14 days of its deletion shows "Deleted on" and the date after its message count, in a warning colour in the last 3 days.'
    });

    // 2 · Opened, the chat says so above the message field.
    await d.step(2, 'The chat says when it is deleted, and how to keep it');
    await d.click(page.getByRole('link', { name: new RegExp(question) }).first());
    const notice = page.getByTestId('chat-deletion-notice').filter({ visible: true });
    await expect(notice).toBeVisible();
    await d.point(notice);
    await d.pause();
    await d.shot({
      slug: '02-chat-notice',
      title: 'The notice in the chat',
      description:
        'Above the message field: "This chat will be deleted on …. Send a message to keep it." A new message moves the date.'
    });

    // 3 · Settings → Usage says how long everything is kept.
    await d.step(3, 'Usage says how long chats and files are kept');
    await page.goto('/settings/usage');
    const card = page.getByTestId('usage-kept-for');
    await expect(card).toBeVisible();
    await expect(page.getByTestId('usage-kept-for-chats')).toContainText('10');
    await card.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-usage-kept-for',
      title: 'Kept for, on the Usage page',
      description:
        'Settings → Usage: the Kept for card names how long chats, temporary chats and original files are kept, from the person’s groups or the installation.'
    });
  }
});
