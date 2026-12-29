// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The person's say over sub-agents in a chat (#4668): a call that started no
 * sub-agent says why in its row, and the "+" menu of the message box has a
 * switch that keeps sub-agents out of the chat. While it is off, a chip under
 * the message box says so, and the next message is sent with the choice.
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:delegate-short` makes the answer call `delegate` with a task
 * that is too short, so no sub-agent starts (`tests/config/e2e-scripts.mjs`).
 *
 * The journey switches the preview feature on; the cleanup takes it back and
 * deletes the chat, so every look starts from a fresh install's state.
 */

const APP_ID = 'chat';

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

defineWalkthrough({
  name: 'sub-agents-switch',
  title: 'Sub-agents: switch them off for a chat, and see why none started',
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

    // 1 · A call that starts no sub-agent says why.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    const send = visible(page.getByRole('button', { name: t('common.send'), exact: true }));
    await expect(input).toBeEditable();
    await d.step(1, 'A sub-agent that did not start says why');
    await d.type(input, 'e2e-script:delegate-short');
    await d.click(send);
    await expect(visible(page.getByText('E2E script delegate-short: done'))).toBeVisible({
      timeout: 30_000
    });
    const headline = visible(
      page.getByRole('button', {
        name: new RegExp(t('chat.subAgent.count.refused', { count: 1 }))
      })
    );
    await expect(headline).toBeVisible();
    await d.click(headline);
    const row = visible(page.getByTestId('subagent-row'));
    await expect(row).toContainText(t('chat.subAgent.refusal.task_rejected'));
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(row);
    await d.pause();
    await d.shot({
      slug: '01-not-started',
      title: 'Why no sub-agent started',
      description:
        'The answer asked for a sub-agent with a task of three words. The row says "Not started: its task was too short." instead of a task.'
    });

    // 2 · The switch in the "+" menu.
    await d.step(2, 'The switch for sub-agents in the + menu');
    await d.click(visible(page.getByRole('button', { name: t('commandMenu.label') })));
    const option = visible(
      page.getByRole('option', { name: new RegExp(`^${t('chat.subAgent.switch.label')}`) })
    );
    await expect(option).toHaveAttribute('aria-checked', 'true');
    await d.point(option);
    await d.pause();
    await d.shot({
      slug: '02-switch',
      title: 'The switch "Sub-agents"',
      description:
        'The "+" menu lists "Sub-agents" under the tools, switched on: iHub decides whether a task needs sub-agents.'
    });

    // 3 · Off: a chip under the message box says so.
    await d.step(3, 'Off for this chat');
    await d.click(option);
    await expect(option).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    const chip = visible(page.getByTestId('sub-agents-off-chip'));
    await expect(chip).toBeVisible();
    await d.point(chip);
    await d.pause();
    await d.shot({
      slug: '03-off',
      title: 'No sub-agents in this chat',
      description:
        'With the switch off, a chip under the message box says "No sub-agents". A click on it switches them on again.'
    });

    // 4 · The next message is sent with the choice.
    await d.step(4, 'The next message goes without sub-agents');
    const sent = page.waitForRequest(
      request =>
        request.method() === 'POST' && (request.postData() || '').includes('"subAgentsEnabled"')
    );
    await d.type(input, 'Which hotel limits apply in 2025?');
    await d.click(send);
    expect((await sent).postDataJSON().subAgentsEnabled).toBe(false);
    await expect(send).toBeVisible({ timeout: 30_000 });
    await expect(chip).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-next-message',
      title: 'The answer without sub-agents',
      description:
        'The next message was answered without the sub-agent tool on offer. The chip stays: the chat remembers the switch.'
    });
  }
});
