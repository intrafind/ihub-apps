// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Helpers of the real-server iFinder browser suite (`playwright.ifinder.config.js`):
 * signing in, the stand-in's control endpoint, projects through the real API,
 * and the steps of the browser flow on a page. Nothing here intercepts a
 * request: the page talks to the real server, the server to the stand-in.
 *
 * Every path goes through the project's base path (`''` or `/ihub`,
 * {@link basePathOf}), so the same spec runs on both deployments.
 */

import { expect } from '@playwright/test';
import { CONTROL_URL, PROFILE, QUERY } from '../../config/ifinder-e2e-scenario.mjs';

/**
 * The path prefix of the deployment the running project tests (`metadata.basePath`).
 *
 * @param {import('@playwright/test').TestInfo} testInfo
 * @returns {string} `''` or `/ihub`
 */
export const basePathOf = testInfo => testInfo.project.metadata?.basePath ?? '';

/**
 * Sign in a local user; the session cookie lands in the page's context, so
 * `page.request` and the page share it. The API answers 502 through the proxy
 * until the server is up; keep trying for a minute then.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} basePath
 * @param {{username: string, password: string}} user
 * @returns {Promise<Object>} The signed-in user as the server answers it
 */
export async function signIn(page, basePath, user) {
  const deadline = Date.now() + 60_000;
  let last = '';
  // A retry loop: each attempt waits for the one before it on purpose.
  while (Date.now() < deadline) {
    const response = await page.request.post(`${basePath}/api/auth/local/login`, {
      data: { username: user.username, password: user.password }
    });
    if (response.status() === 200) {
      // Skip the first-visit disclaimer: it would cover the project page.
      await page.addInitScript(() => {
        window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
      });
      return (await response.json()).user;
    }
    last = `HTTP ${response.status()}`;
    if (![502, 503, 504].includes(response.status())) break;
    await page.waitForTimeout(1_500);
  }
  throw new Error(`Sign-in of ${user.username} failed: ${last}`);
}

/** One call to the control endpoint of the stand-in (`ifinder-e2e-server.mjs`). */
async function control(method, path, body) {
  const response = await fetch(`${CONTROL_URL}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  if (!response.ok) throw new Error(`Control ${method} ${path}: HTTP ${response.status}`);
  return response.json();
}

/** Put the stand-in's index back as seeded and forget the requests it recorded. */
export const resetStandIn = () => control('POST', '/__ifinder/reset');

/**
 * The requests the stand-in got since the last reset.
 *
 * @returns {Promise<Array<{method: string, path: string, query: Object, body?: Object,
 *   bearer: {claims: Object, signedWithInstallationKey: boolean}|null, answered: Object}>>}
 */
export const standInRequests = () => control('GET', '/__ifinder/requests');

/** The searches among {@link standInRequests} (configuration reads left out). */
export async function standInSearches() {
  return (await standInRequests()).filter(request => request.path.endsWith('/_search'));
}

/**
 * Change one document in iFinder, as its author renaming it or an
 * administrator changing its rights would.
 *
 * @param {string} documentId
 * @param {{title?: string, readers?: string[]|null}} change - `readers: null`: everyone may read it.
 */
export const changeDocument = (documentId, change) =>
  control('POST', '/__ifinder/documents', { documentId, ...change });

/**
 * The batch body of E5/E6 for documents of {@link PROFILE}, as the browser sends it.
 *
 * @param {string[]} documentIds
 * @returns {{items: Array<{kind: string, ref: {documentId: string, searchProfile: string}}>}}
 */
export const batchBody = documentIds => ({
  items: documentIds.map(documentId => ({
    kind: 'ifinder-document',
    ref: { documentId, searchProfile: PROFILE }
  }))
});

/**
 * Create a user project as the signed-in user.
 *
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {string} basePath
 * @param {string} name
 * @returns {Promise<string>} its id
 */
export async function createUserProject(request, basePath, name) {
  const created = await request.post(`${basePath}/api/projects`, {
    data: { name, instructions: 'Answer briefly.' }
  });
  expect(created.status(), await created.text()).toBe(201);
  return (await created.json()).id;
}

/**
 * A user project as the server holds it.
 *
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {string} basePath
 * @param {string} projectId
 * @returns {Promise<Object>}
 */
export async function readUserProject(request, basePath, projectId) {
  const response = await request.get(`${basePath}/api/projects/${projectId}`);
  expect(response.status(), await response.text()).toBe(200);
  return response.json();
}

/** The iFinder document ids a project holds, sorted. */
export const documentIdsOf = project =>
  (project.items ?? [])
    .filter(item => item.kind === 'ifinder-document')
    .map(item => item.ref.documentId)
    .sort();

/** Delete a user project (cleanup; a project that is gone already is fine). */
export async function deleteUserProject(request, basePath, projectId) {
  if (!projectId) return;
  await request.delete(`${basePath}/api/projects/${projectId}`);
}

/**
 * Add documents to a user project through E5, as the signed-in user.
 *
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {string} basePath
 * @param {string} projectId
 * @param {string[]} documentIds
 * @returns {Promise<import('@playwright/test').APIResponse>}
 */
export function addByApi(request, basePath, projectId, documentIds) {
  return request.post(`${basePath}/api/projects/${projectId}/items`, {
    data: batchBody(documentIds)
  });
}

/**
 * The response of the next batch add the page sends to `itemsPath` (E5 or E6).
 * It only watches the request; the server answers it.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} itemsPath - `/…/api/projects/{id}/items` or `/…/api/admin/projects/{id}/items`
 * @returns {Promise<import('@playwright/test').Response>}
 */
export function nextBatchAdd(page, itemsPath) {
  return page.waitForResponse(
    response =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === itemsPath
  );
}

/**
 * Open the add dialog with `addButton` and switch to its iFinder tab.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} addButton - The name of the button that opens the dialog
 * @returns {Promise<import('@playwright/test').Locator>} the dialog
 */
export async function openIFinderTab(page, addButton) {
  await page.getByRole('button', { name: addButton, exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'iFinder' }).click();
  await expect(
    dialog.getByRole('searchbox', { name: 'Search documents in iFinder' })
  ).toBeVisible();
  return dialog;
}

/**
 * Search the browser for {@link QUERY} (or `query`) and wait for the first row.
 *
 * @param {import('@playwright/test').Locator} dialog
 * @param {string} [query]
 * @returns {Promise<import('@playwright/test').Locator>} the result options
 */
export async function search(dialog, query = QUERY) {
  const box = dialog.getByRole('searchbox', { name: 'Search documents in iFinder' });
  await box.fill(query);
  await box.press('Enter');
  const options = dialog
    .locator('[role="listbox"][aria-multiselectable="true"]')
    .getByRole('option');
  await expect(options.first()).toBeVisible();
  return options;
}

/**
 * The result row of a document, by its title (the titles the specs use are
 * unique on page 1, `ifinder-e2e-scenario.mjs`).
 *
 * @param {import('@playwright/test').Locator} dialog
 * @param {string} title
 * @returns {import('@playwright/test').Locator}
 */
export const resultRow = (dialog, title) =>
  dialog
    .locator('[role="listbox"][aria-multiselectable="true"]')
    .getByRole('option')
    .filter({ hasText: title });

/**
 * Select documents by their titles and check each row says so.
 *
 * @param {import('@playwright/test').Locator} dialog
 * @param {string[]} titles
 */
export async function selectByTitle(dialog, titles) {
  // One row after the other, as a user clicks them: each click changes the selection.
  for (const title of titles) {
    const row = resultRow(dialog, title);
    await expect(row).toHaveCount(1);
    await row.click();
    await expect(row).toHaveAttribute('aria-selected', 'true');
  }
}

/**
 * "Review and add (n)", then "Add n documents".
 *
 * @param {import('@playwright/test').Locator} dialog
 * @param {number} count
 */
export async function reviewAndAdd(dialog, count) {
  await dialog.getByRole('button', { name: `Review and add (${count})` }).click();
  await expect(
    dialog.getByRole('heading', { name: `${count} document${count === 1 ? '' : 's'} selected` })
  ).toBeVisible();
  await dialog
    .getByRole('button', { name: `Add ${count} document${count === 1 ? '' : 's'}`, exact: true })
    .click();
}

/** The rows of the project page's Documents list marked "New". */
export const newBadges = page => page.getByText('New', { exact: true });

/** A row of the project page's Documents list, by item id. */
export const itemRow = (page, itemId) => page.locator(`[data-item-id="${itemId}"]`);
