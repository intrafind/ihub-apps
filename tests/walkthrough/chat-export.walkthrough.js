// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough, signInByApi } from './kit.js';

/**
 * Admin → Governance → Export chats: a member exports the chats of everybody, gets the password
 * once and downloads the file; then the chats of one person. Afterwards the admin leaves the
 * group again and the exports are gone.
 */

const MEMBERS = '/api/admin/governance/members';
const EXPORTS = '/api/admin/governance/exports';
const ADMIN_ID = 'user_demo_admin';

async function removeExports(request) {
  const response = await request.get(EXPORTS);
  if (!response.ok()) return;
  const { items } = await response.json();
  for (const { id } of items) await request.delete(`${EXPORTS}/${id}`);
}

defineWalkthrough({
  name: 'chat-export',
  title: 'Export the chats of everybody or of one person',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await signInByApi({ request }, ADMIN);
    await removeExports(request);
    await request.delete(`${MEMBERS}/${ADMIN_ID}`);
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
    const joined = await request.post(MEMBERS, { data: { userIds: [ADMIN_ID] } });
    expect(joined.ok()).toBe(true);

    // 1 · The card members get.
    await d.step(1, 'Open Governance and go to the export');
    await page.goto('/admin/governance');
    const card = page.getByTestId('chat-export');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.scrollIntoViewIfNeeded();
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-export-card',
      title: 'Export chats',
      description: 'A member chooses whose chats to export and, if needed, a period.'
    });

    // 2 · An export of everybody asks first.
    await d.step(2, 'Export the chats of everybody');
    const start = card.getByRole('button', { name: t('admin.governance.export.start') });
    await start.click();
    const question = page.getByRole('alertdialog');
    await expect(question).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-confirm',
      title: 'The question before an export of everybody',
      description: 'The other members hear about it, and it needs disk space.'
    });

    // 3 · The password, once.
    await d.step(3, 'Copy the password');
    await question.getByRole('button', { name: t('admin.governance.export.start') }).click();
    const reveal = page.getByRole('dialog');
    const password = reveal.getByLabel(t('admin.governance.export.password.label'), {
      exact: true
    });
    await expect(password).toHaveValue(/^([a-z2-9]{4}-){5}[a-z2-9]{4}$/);
    await d.point(password);
    await d.pause();
    await d.shot({
      slug: '03-password',
      title: 'The password of the export',
      description: 'iHub shows it once and cannot show it again.'
    });
    // Without copying (a browser under test may refuse the clipboard) the dialog warns once.
    await reveal.getByRole('button', { name: t('common.done') }).click();
    await reveal.getByRole('button', { name: t('common.secretReveal.closeAnyway') }).click();
    await expect(reveal).toBeHidden();

    // 4 · The finished export.
    await d.step(4, 'Download the finished export');
    const list = page.getByTestId('chat-export-list');
    const file = list.getByRole('link').first();
    await expect(file).toBeVisible({ timeout: 30_000 });
    await list.scrollIntoViewIfNeeded();
    await d.point(file);
    await d.pause();
    await d.shot({
      slug: '04-finished',
      title: 'A finished export',
      description: 'What it holds, until when it can be downloaded, and its files.'
    });
    const [download] = await Promise.all([page.waitForEvent('download'), file.click()]);
    expect(download.suggestedFilename()).toMatch(/^ihub-chats-.*-01-of-01\.zip$/);

    // 5 · One person.
    await d.step(5, 'Or choose one person');
    await card.getByRole('radio', { name: t('admin.governance.export.scopes.person') }).check();
    await card.getByRole('button', { name: t('admin.governance.export.person') }).click();
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByRole('option').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '05-one-person',
      title: 'The chats of one person',
      description: 'For example when somebody asks for their data.'
    });
    await page.keyboard.press('Escape');

    // 6 · On record.
    await d.step(6, 'See the exports on record');
    const record = page.getByTestId('governance-record');
    await record.getByRole('button', { name: t('admin.governance.record.exports') }).click();
    await expect(record.getByText(/Started an export of all chats/).first()).toBeVisible();
    await record.scrollIntoViewIfNeeded();
    await d.point(record);
    await d.pause();
    await d.shot({
      slug: '06-on-record',
      title: 'Exports on record',
      description: 'Who exported whose chats, and who downloaded the files.'
    });

    // 7 · What a user sees in a temporary chat.
    await d.step(7, 'What a temporary chat says');
    await page.goto('/apps/chat');
    await page
      .getByRole('button', { name: t('chat.ephemeral.label') })
      .first()
      .click();
    // The page holds one input per layout; one is shown.
    const note = page
      .getByText(t('chat.ephemeral.activeNotice', { hours: 24 }))
      .filter({ visible: true });
    await expect(note).toBeVisible();
    await d.point(note);
    await d.pause();
    await d.shot({
      slug: '07-temporary-chat',
      title: 'The note in a temporary chat',
      description:
        'It says that members of Governance can read and export the chat until it is deleted.'
    });

    // A second play starts without the exports of this one.
    await removeExports(request);
  }
});
