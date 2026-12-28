// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough, signInByApi } from './kit.js';

/**
 * Admin → Governance: an admin allows people to export the chats of their own. The page with the
 * chats then offers it: an export runs, and its file is downloaded without a password.
 * Afterwards the switch is off again and the export is gone.
 */

const SETTINGS = '/api/admin/governance/settings';
const EXPORTS = '/api/chat-exports';

async function reset(request) {
  const response = await request.get(EXPORTS);
  if (response.ok()) {
    for (const { id } of (await response.json()).items) await request.delete(`${EXPORTS}/${id}`);
  }
  await request.patch(SETTINGS, { data: { ownChatExport: false } });
}

defineWalkthrough({
  name: 'own-chat-export',
  title: 'People export the chats of their own',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await signInByApi({ request }, ADMIN);
    await reset(request);
  },
  journey: async ({ page, d, t }) => {
    const { request } = page.context();
    // A chat to export, asked the way the chat page asks.
    const turn = await request.post(`/api/apps/chat/chat/chat-${randomUUID()}`, {
      data: { messages: [{ role: 'user', content: 'What is iHub?', messageId: 'm1' }] },
      headers: { accept: 'text/event-stream' },
      timeout: 30_000
    });
    expect(turn.ok(), `asking a question: ${turn.status()}`).toBe(true);

    // 1 · The switch.
    await d.step(1, 'Allow it on the Governance page');
    await page.goto('/admin/governance');
    const card = page.getByTestId('own-chat-export-switch');
    const toggle = card.getByRole('switch');
    await expect(toggle).toBeEnabled({ timeout: 20_000 });
    await expect(toggle).not.toBeChecked();
    await card.scrollIntoViewIfNeeded();
    await d.point(toggle);
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(
      page
        .getByTestId('governance-record')
        .getByText(/Allowed people to export/)
        .first()
    ).toBeVisible();
    await d.pause();
    await toggle.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.shot({
      slug: '01-switch',
      title: 'The switch on the Governance page',
      description: 'Off at first. The record below shows who changed it.'
    });

    // 2 · The button on the page with the chats.
    await d.step(2, 'Open your chats');
    await page.goto('/chats');
    const open = page.getByRole('button', { name: t('chatHistory.export.open') });
    await expect(open).toBeVisible({ timeout: 20_000 });
    await d.point(open);
    await d.pause();
    await d.shot({
      slug: '02-your-chats',
      title: 'Export chats on the page with the chats',
      description: 'Everybody who is signed in finds it here while it is allowed.'
    });

    // 3 · The dialog.
    await d.step(3, 'Choose a period, or export everything');
    await open.click();
    const dialog = page.getByRole('dialog');
    const start = dialog.getByRole('button', { name: t('admin.governance.export.start') });
    await expect(start).toBeEnabled();
    await d.pause();
    await d.shot({
      slug: '03-dialog',
      title: 'What the export holds',
      description: 'All chats or a period, as files without a password.'
    });

    // 4 · The finished export.
    await d.step(4, 'Download the file');
    await start.click();
    const file = dialog.getByRole('link').first();
    await expect(file).toBeVisible({ timeout: 30_000 });
    await d.point(file);
    await d.pause();
    await d.shot({
      slug: '04-finished',
      title: 'The finished export',
      description: 'It can be downloaded for 24 hours. A new export replaces it.'
    });
    const [download] = await Promise.all([page.waitForEvent('download'), file.click()]);
    expect(download.suggestedFilename()).toMatch(/^ihub-chats-.*-01-of-01\.zip$/);

    // A second play starts without the export and with the switch off.
    await reset(request);
  }
});
