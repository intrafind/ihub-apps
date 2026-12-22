// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Usage Reports → Storage and the start page's "Uploaded files" card:
 * how much space uploaded files take in total and per user.
 *
 * Uploads a few text files into two chats of the signed-in admin first; the
 * chats are deleted afterwards.
 */

const chats = [];

async function upload(request, chatId, name, kilobytes) {
  const response = await request.post(`/api/chats/${chatId}/files`, {
    multipart: {
      file: {
        name,
        mimeType: 'text/plain',
        buffer: Buffer.from('Quarterly figures and notes. '.repeat(kilobytes * 35))
      }
    }
  });
  if (!response.ok()) throw new Error(`Uploading ${name} failed: HTTP ${response.status()}`);
}

defineWalkthrough({
  name: 'admin-storage-overview',
  title: 'See how much file storage each user takes',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    for (const chatId of chats.splice(0)) await request.delete(`/api/chats/${chatId}`);
  },
  journey: async ({ page, d, t }) => {
    for (const files of [
      [
        ['report-q3.txt', 120],
        ['minutes.txt', 40]
      ],
      [['contract-draft.txt', 80]]
    ]) {
      const chatId = crypto.randomUUID();
      chats.push(chatId);
      for (const [name, kb] of files) await upload(page.request, chatId, name, kb);
    }

    // 1 · The start page: the total and the largest users.
    await d.step(1, 'See the total on the admin start page');
    await page.goto('/admin');
    const card = page.getByTestId('admin-file-storage-card');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.scrollIntoViewIfNeeded();
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-start-page-card',
      title: 'Uploaded files on the start page',
      description:
        'The admin start page shows how much space uploaded files take, how many files and users there are, and the three largest users.'
    });

    // 2 · The Storage tab: totals and every user with files.
    await d.step(2, 'Open storage by user');
    await card.getByRole('link').click();
    const overview = page.getByTestId('admin-storage-overview');
    await expect(overview).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('tab', { name: t('admin.usage.tabs.storage') })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(overview.getByRole('row')).not.toHaveCount(1);
    await d.point(overview);
    await d.pause();
    await d.shot({
      slug: '02-storage-tab',
      title: 'Storage by user',
      description:
        'Usage Reports → Storage: the total against the server limit, files, users with files and the average, then every user with files, largest first.'
    });
  }
});
