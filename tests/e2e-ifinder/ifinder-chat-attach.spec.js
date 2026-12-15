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
 * documents…" opens the iFinder browser over the chat; picked documents land
 * in the composer as files, read from iFinder by the server with the user's
 * rights, and an attached search becomes the set the chat's iFinder searches
 * run inside. The chat app is the default `ifinder-search`, which binds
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

  test('attaches a search the chat then searches inside, sent with every message until removed', async ({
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
      dialog.getByRole('heading', { name: 'This search, for the chat to search in' })
    ).toBeVisible();
    // No best N: the chat gets no documents from the search, it searches inside it.
    await expect(dialog.getByTestId('ifinder-search-scope')).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: /Documents the/ })).toHaveCount(0);
    await dialog.getByRole('textbox', { name: 'Name in the chat' }).fill('Framework contracts');
    await dialog.getByRole('button', { name: 'Attach this search', exact: true }).last().click();

    await expect(page.getByRole('dialog', { name: 'Attach from iFinder' })).toBeHidden();
    // Nothing was uploaded: the search is a chip of the composer, not a file.
    await expect(attachedCount(page, 1)).toHaveCount(0);
    const chip = page.locator('[data-chip="search-ifinder"]').filter({ visible: true });
    await expect(chip).toContainText('Framework contracts');

    // The next message carries the search: its query and profile, under its name.
    const composer = page.locator('textarea.chat-input-textarea:visible');
    const turn = page.waitForRequest(
      request =>
        request.method() === 'POST' &&
        /\/api\//.test(request.url()) &&
        (request.postData() || '').includes('"integrationSearches"')
    );
    await composer.first().fill('Which notice periods do these contracts have?');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const sent = (await turn).postDataJSON();
    expect(sent.integrationSearches.ifinder).toMatchObject({
      name: 'Framework contracts',
      query: QUERY
    });
    expect(typeof sent.integrationSearches.ifinder.searchProfile).toBe('string');
    // The server checked the search and accepted the turn.
    const accepted = await (await turn).response();
    expect(accepted.status()).toBeLessThan(400);

    // Removed: the chip goes, and the next message says the chat has no search any more.
    await chip.getByRole('button', { name: 'Remove the search Framework contracts' }).click();
    await expect(chip).toHaveCount(0);
  });
  test('a new chat starts without the search the previous chat had', async ({ page }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADA);
    await page.goto(`${base}${APP_PATH}`);
    const dialog = await openAttachDialog(page);
    await search(dialog);
    await expect(resultRow(dialog, doc(1).title)).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Attach this search' }).first().click();
    await dialog.getByRole('textbox', { name: 'Name in the chat' }).fill('Framework contracts');
    await dialog.getByRole('button', { name: 'Attach this search', exact: true }).last().click();
    const chip = page.locator('[data-chip="search-ifinder"]').filter({ visible: true });
    await expect(chip).toContainText('Framework contracts');

    // Start the chat, so the tab holds no stored settings to reset from.
    const composer = page.locator('textarea.chat-input-textarea:visible').first();
    const first = page.waitForRequest(
      request =>
        request.method() === 'POST' && (request.postData() || '').includes('"integrationSearches"')
    );
    await composer.fill('Which notice periods do these contracts have?');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    expect((await first).postDataJSON().integrationSearches.ifinder.name).toBe(
      'Framework contracts'
    );

    // The header's "New Chat" starts the next chat in place, without loading the page again
    // (the sidebar's link loads it, which resets every setting anyway).
    page.once('dialog', confirm => confirm.accept());
    await page.getByRole('button', { name: 'More chat actions' }).click();
    await page.getByRole('menuitem', { name: 'New Chat' }).click();
    await expect(chip).toHaveCount(0);

    // The new chat's first message names no search.
    const next = page.waitForRequest(
      request =>
        request.method() === 'POST' && (request.postData() || '').includes('"Any contracts?"')
    );
    await composer.fill('Any contracts?');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    expect((await next).postDataJSON().integrationSearches).toBeUndefined();
  });
});
