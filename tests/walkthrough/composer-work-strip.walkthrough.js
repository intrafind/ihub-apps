// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * One line above the message box for what goes on in a chat (#4672): an
 * answer lets a sub-agent work on in the background and schedules a
 * follow-up. Instead of a chip per item, one line counts both kinds; "Show"
 * opens the chips, where the sub-agent is stopped and the follow-up cancelled.
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:background-and-followup` makes the answer call `delegate` with
 * `background: true` and `schedule_followup` (`tests/config/e2e-scripts.mjs`).
 * The sub-agent hangs at the stub until the journey stops it.
 *
 * The journey switches the preview features on; the cleanup takes them back
 * and deletes the chat.
 */

const APP_ID = 'chat';

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

defineWalkthrough({
  name: 'composer-work-strip',
  title: 'One line above the message box for what goes on in the chat',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', {
      data: { subAgents: false, followUps: false, parallelToolCalls: false }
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
      data: { subAgents: true, followUps: true, parallelToolCalls: true }
    });
    expect(on.ok()).toBe(true);

    // 1 · One answer starts both; one line counts them.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.step(1, 'An answer leaves a sub-agent working and a follow-up waiting');
    await d.type(input, 'e2e-script:background-and-followup');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    // The chat started a sub-agent, so the follow-up asks first.
    const approve = visible(
      page.getByRole('button', { name: t('chat.toolApproval.approve'), exact: true })
    );
    await expect(approve).toBeVisible({ timeout: 30_000 });
    await d.click(approve);
    await expect(
      visible(page.getByText('A sub-agent reads the supplier contracts, and I look at ticket'))
    ).toBeVisible({ timeout: 30_000 });
    const strip = visible(page.getByTestId('composer-work-strip'));
    await expect(strip).toBeVisible({ timeout: 15_000 });
    await expect(strip).toContainText(t('chat.work.background_one', { count: 1 }));
    await expect(strip).toContainText(t('chat.work.followUps_one', { count: 1 }));
    await expect(visible(page.getByTestId('background-sub-agent-chip'))).toHaveCount(0);
    await d.point(strip);
    await d.pause();
    await d.shot({
      slug: '01-one-line',
      title: 'One line for what goes on',
      description:
        'Above the message box, one line says that 1 sub-agent works and 1 follow-up waits. A button Show is at its end. The chips of the single items are not shown.'
    });

    // 2 · Show opens the chips.
    await d.step(2, 'Show the items');
    await d.click(strip.getByRole('button', { name: t('chat.work.show'), exact: true }));
    const background = visible(page.getByTestId('background-sub-agent-chip'));
    const followUp = visible(page.getByTestId('follow-up-chip'));
    await expect(background).toBeVisible();
    await expect(followUp).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-open',
      title: 'The items behind the line',
      description:
        'Below the line, a chip names the sub-agent with how long it has worked and a Stop button, and a chip names the follow-up for tomorrow at 9:00 with a button to cancel it. The button on the line now says Hide.'
    });

    // 3 · With one kind left, its chip stands alone again.
    await d.step(3, 'Stop the sub-agent');
    await d.click(background.getByRole('button'));
    await expect(page.getByTestId('background-sub-agent-chip')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('composer-work-strip')).toHaveCount(0);
    await expect(followUp).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-one-kind',
      title: 'One kind left',
      description:
        'The sub-agent was stopped. Only the follow-up is left, so its chip stands alone above the message box and the counting line is gone.'
    });
  }
});
