// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Sub-agents in the background (#3196): the answer lets a sub-agent go on
 * after it ended. Its row says "Continues in the background" and a chip above
 * the composer shows it while it works, with Stop. When it is done, its report
 * wakes the chat: an answer starts by itself, with the line "Started because a
 * sub-agent finished".
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:delegate-background` makes the answer call `delegate` with
 * `background: true`; the sub-agent's own script writes its report slowly, so
 * the chip can be seen (`tests/config/e2e-scripts.mjs`).
 *
 * `platform.runs.subAgents.background` is set in the end-to-end contents
 * (`tests/config/e2e-contents.mjs`); the journey switches the preview feature
 * on, and the cleanup takes it back and deletes the chat, so every look starts
 * from a fresh install's state.
 */

const APP_ID = 'chat';

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

defineWalkthrough({
  name: 'background-sub-agents',
  title: 'Sub-agents in the background: the report comes back to the chat',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', { data: { subAgents: false } });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
    if (!off.ok()) throw new Error(`Switching the feature off failed: HTTP ${off.status()}`);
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
    const on = await page.request.put('/api/admin/features', { data: { subAgents: true } });
    expect(on.ok()).toBe(true);

    // 1 · The answer lets a sub-agent go on; the row and a chip say so.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.step(1, 'The answer lets a sub-agent work in the background');
    await d.type(input, 'e2e-script:delegate-background');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    await expect(
      visible(page.getByText('A sub-agent reads the supplier contracts in the background.'))
    ).toBeVisible({ timeout: 30_000 });
    const chip = visible(page.getByTestId('background-sub-agent-chip'));
    await expect(chip).toBeVisible({ timeout: 15_000 });
    const headline = visible(
      page.getByRole('button', {
        name: new RegExp(t('chat.subAgent.count.total_one', { count: 1 }))
      })
    );
    if ((await headline.getAttribute('aria-expanded')) === 'false') await d.click(headline);
    await expect(visible(page.getByTestId('subagent-background'))).toBeVisible();
    await d.point(chip);
    await d.pause();
    await d.shot({
      slug: '01-background',
      title: 'A sub-agent works in the background',
      description:
        'The answer ended, and its sub-agent goes on. Its row says "Continues in the background". A chip above the message field names its task, says how long it has worked and has a Stop button.'
    });

    // 2 · Its report wakes the chat: an answer starts by itself.
    await d.step(2, 'The report comes back and the chat continues');
    const wakeLine = visible(page.getByTestId('wake-line'));
    await expect(async () => {
      await page.reload();
      await expect(wakeLine).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 90_000 });
    await expect(
      visible(page.getByText('The sub-agent is done: three supplier contracts end this year.'))
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('background-sub-agent-chip')).toHaveCount(0);
    // The line names the sub-agent; its name opens the stored report.
    await expect(wakeLine.getByTestId('wake-sub-agent')).toHaveCount(1);
    await expect(wakeLine.getByTestId('wake-sub-agent').getByRole('button')).toBeVisible();
    await wakeLine.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(wakeLine);
    await d.pause();
    await d.shot({
      slug: '02-woken',
      title: 'The chat continues with the report',
      description:
        'When the sub-agent is done, its report comes back to the chat and an answer starts by itself. A line above it says "Started because a sub-agent finished" and names the sub-agent; the name opens its report. The chip is gone.'
    });
  }
});
