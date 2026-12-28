// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Follow-ups in a chat (#3197): the person asks the chat to look again
 * tomorrow, the answer schedules a follow-up, and a chip above the composer
 * shows it. The chip opens the exact time and the prompt iHub wrote for
 * itself; the Notifications page lists it under "Scheduled"; the owner cancels it.
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:followup-later` makes the answer call `schedule_followup` for
 * tomorrow 09:00 (`tests/config/e2e-scripts.mjs`). Nothing fires during the
 * journey.
 *
 * The journey switches the preview features on; the cleanup takes them back
 * and deletes the chats, so every look starts from a fresh install's state.
 */

const APP_ID = 'chat';

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

defineWalkthrough({
  name: 'follow-ups',
  title: 'Follow-ups: a chat comes back to you later',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', {
      data: { followUps: false }
    });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
    if (!off.ok()) throw new Error(`Switching the features off failed: HTTP ${off.status()}`);
    const chats = await request.get('/api/chats');
    if (!chats.ok()) throw new Error(`Listing the chats failed: HTTP ${chats.status()}`);
    for (const chat of (await chats.json()).items || []) {
      const deleted = await request.delete(`/api/chats/${chat.id}`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', {
      data: { followUps: true }
    });
    expect(on.ok()).toBe(true);

    // 1 · The answer schedules a follow-up; a chip above the composer shows it.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.step(1, 'Ask the chat to look again tomorrow');
    await d.type(input, 'e2e-script:followup-later');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    await expect(
      visible(page.getByText('I will look at ticket IT-4711 again tomorrow at 9:00.'))
    ).toBeVisible({ timeout: 30_000 });
    const chip = visible(page.getByTestId('follow-up-chip'));
    await expect(chip).toBeVisible({ timeout: 15_000 });
    await d.point(chip);
    await d.pause();
    await d.shot({
      slug: '01-chip',
      title: 'A chip for the follow-up',
      description:
        'The answer scheduled a follow-up for tomorrow at 9:00. A chip above the message field says "Follow-up tomorrow 09:00" and has a button to cancel it.'
    });

    // 2 · The chip opens: the exact time, the prompt iHub wrote, what cancels it.
    await d.step(2, 'Open the follow-up');
    await d.click(chip.locator('button[aria-expanded]'));
    const panel = visible(page.getByTestId('follow-up-panel'));
    await expect(panel).toContainText('IT-4711');
    await d.point(panel);
    await d.pause();
    await d.shot({
      slug: '02-panel',
      title: 'What the follow-up will do',
      description:
        'The panel shows the exact time with the time zone, the instruction iHub wrote for itself, and that the follow-up is cancelled if you write in the chat first.'
    });

    // 3 · The Notifications page lists it under Scheduled.
    await d.step(3, 'See it on the Notifications page');
    const chatUrl = page.url();
    await page.goto('/notifications');
    const scheduled = page.getByTestId('activity-scheduled');
    await expect(scheduled.getByTestId('activity-scheduled-item')).toHaveCount(1, {
      timeout: 15_000
    });
    await scheduled.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(scheduled);
    await d.pause();
    await d.shot({
      slug: '03-notifications',
      title: 'Scheduled work on the Notifications page',
      description:
        'The Notifications page has a section Scheduled. It lists the follow-up with its chat and when it runs, and links to all scheduled tasks.'
    });

    // 4 · Back in the chat, the owner cancels it; the chip goes.
    await d.step(4, 'Cancel the follow-up');
    await page.goto(chatUrl);
    const again = visible(page.getByTestId('follow-up-chip'));
    await expect(again).toBeVisible({ timeout: 15_000 });
    await d.click(again.getByRole('button', { name: /^Cancel|abbrechen$/ }));
    await expect(page.getByTestId('follow-up-chip')).toHaveCount(0);
    await d.pause();
    await d.shot({
      slug: '04-cancelled',
      title: 'The follow-up is cancelled',
      description: 'After Cancel, the chip is gone and nothing will run tomorrow.'
    });
  }
});
