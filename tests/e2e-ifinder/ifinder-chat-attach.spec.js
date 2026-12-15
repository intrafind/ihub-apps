// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import { ADA, PAGE1, QUERY } from '../config/ifinder-e2e-scenario.mjs';
import {
  basePathOf,
  resetStandIn,
  resultRow,
  search,
  selectByTitle,
  signIn
} from './helpers/ifinderHarness.js';
import { commandRow, openCommandMenu } from '../e2e/helpers/commandMenu.js';

/**
 * Attach from iFinder in a chat (concept `ifinder-project-browser`, 11.2),
 * against the real server and the iFinder stand-in: "+" → "iFinder
 * documents…" opens the iFinder browser over the chat; picked documents and a
 * search land in the composer as files, read from iFinder by the server with
 * the user's rights. The chat app is the default `ifinder-search`, which binds
 * iFinder.
 */

const APP_PATH = '/apps/ifinder-search';

/** A document of page 1 by its position (`ifinder-e2e-scenario.mjs`). */
const doc = index => PAGE1[index];

/** "+" → "iFinder documents…" in the open chat; returns the dialog. */
async function openAttachDialog(page) {
  const list = await openCommandMenu(page);
  const row = commandRow(list, 'iFinder documents…');
  await expect(row).toBeVisible();
  await row.click();
  const dialog = page.getByRole('dialog', { name: 'Attach from iFinder' });
  await expect(
    dialog.getByRole('searchbox', { name: 'Search documents in iFinder' })
  ).toBeVisible();
  return dialog;
}

/** The composer's count line, "2 file(s) attached" (the page keeps a hidden copy). */
const attachedCount = (page, count) =>
  page.getByText(`${count} file(s) attached`).filter({ visible: true });

test.describe('Attach from iFinder in a chat', () => {
  test.beforeEach(async () => {
    await resetStandIn();
  });

  test('attaches two picked documents to the composer, read by the server', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADA);
    await page.goto(`${base}${APP_PATH}`);
    const dialog = await openAttachDialog(page);
    await search(dialog);
    const chosen = [doc(1), doc(2)];
    await selectByTitle(
      dialog,
      chosen.map(hit => hit.title)
    );

    const uploads = [];
    page.on('request', request => {
      if (request.method() === 'POST' && /\/api\/chats\/[^/]+\/files$/.test(request.url())) {
        uploads.push(request.postDataJSON?.() ?? null);
      }
    });

    // The chat's words: "Review and attach", "Attach 2 documents".
    await dialog.getByRole('button', { name: 'Review and attach (2)' }).click();
    await expect(dialog.getByRole('heading', { name: '2 documents selected' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Attach 2 documents', exact: true }).click();

    await expect(page.getByRole('dialog', { name: 'Attach from iFinder' })).toBeHidden();
    await expect(attachedCount(page, 2)).toBeVisible();
    // Read by the server and kept with the chat, not only sent with the message.
    await expect(page.getByTestId('attached-file-stored').filter({ visible: true })).toHaveCount(2);
    for (const hit of chosen) {
      await expect(page.getByText(hit.fileName).filter({ visible: true }).first()).toBeVisible();
    }
    // By reference: the page sends the document ids, the server fetches the documents.
    expect(uploads.map(body => body?.source?.kind)).toEqual([
      'ifinder-document',
      'ifinder-document'
    ]);
    expect(uploads.map(body => body.source.ref.documentId)).toEqual(
      chosen.map(hit => hit.documentId)
    );

    // Opened again, the attached documents are marked as such and left out of a second attach.
    const again = await openAttachDialog(page);
    await search(again);
    await selectByTitle(again, [doc(1).title]);
    await again.getByRole('button', { name: 'Review and attach (1)' }).click();
    await expect(again.getByText('1 is already attached and is left out.')).toBeVisible();
  });

  test('attaches a search as one file the server makes from its best documents', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADA);
    await page.goto(`${base}${APP_PATH}`);
    const dialog = await openAttachDialog(page);
    await search(dialog);
    await expect(resultRow(dialog, doc(1).title)).toHaveCount(1);

    await dialog.getByRole('button', { name: 'Attach this search' }).first().click();
    await expect(
      dialog.getByRole('heading', { name: 'This search, as it finds documents now' })
    ).toBeVisible();
    const name = dialog.getByRole('textbox', { name: 'File name' });
    await name.fill('Framework contracts');

    const stored = page.waitForResponse(
      response =>
        response.request().method() === 'POST' && /\/api\/chats\/[^/]+\/files$/.test(response.url())
    );
    await dialog.getByRole('button', { name: 'Attach this search', exact: true }).last().click();
    const response = await stored;
    expect(response.status()).toBe(201);
    const sent = response.request().postDataJSON();
    expect(sent.source.kind).toBe('ifinder-query');
    expect(sent.source.ref.query).toBe(QUERY);
    expect(sent.source.name).toBe('Framework contracts');

    await expect(page.getByRole('dialog', { name: 'Attach from iFinder' })).toBeHidden();
    await expect(attachedCount(page, 1)).toBeVisible();
    await expect(
      page.getByText('Framework contracts.txt', { exact: true }).filter({ visible: true })
    ).toBeVisible();
    // The server ran the search itself, with the user's rights, and kept the file.
    await expect(page.getByTestId('attached-file-stored').filter({ visible: true })).toHaveCount(1);
  });
});
