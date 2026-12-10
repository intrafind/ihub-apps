// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A real user project whose page adds documents through the iFinder browser
 * against the mocked iFinder routes (`ifinderBrowserRoutes.js`), for the
 * browser's e2e spec and its axe scans (plan 5.2 S6c).
 *
 * The project is created on the real server (user projects switched on for
 * the run and back off afterwards); iFinder is never called. The batch add
 * (E5) is answered here and remembered: the project's `GET` then lists the
 * added items, and their `DELETE` (Undo) removes them again, so the page
 * behaves as it does against the S5 server. Which documents fail can be set
 * per test (`failing`), for the partial outcome.
 *
 * Works at `/` and under a subpath: every request goes through `basePath`
 * (`CRAWL_BASE_PATH` of `playwright.subpath.config.js`).
 *
 * @example
 * const project = await openProjectWithIFinder(page);
 * try {
 *   await project.openBrowser();
 *   …
 * } finally {
 *   await project.dispose();
 * }
 */

import { expect } from '@playwright/test';
import { loadFixture, mockIFinderBrowser } from './ifinderBrowserRoutes.js';

/** The path prefix of a subpath deployment (`/ihub`), or `''` at the root. */
export const BASE_PATH = (process.env.CRAWL_BASE_PATH || '').replace(/\/$/, '');

const ADMIN = {
  username: process.env.TEST_ADMIN_USERNAME || 'admin',
  password: process.env.TEST_ADMIN_PASSWORD || 'password123'
};

/** Every hit of the fixtures by document id, for the names of added items. */
const HITS = new Map(
  [...loadFixture('search-page1').items, ...loadFixture('search-page2').items].map(hit => [
    hit.documentId,
    hit
  ])
);

/**
 * Sign in as the default local admin. The API behind the dev proxy answers
 * 502 until it is up; keep trying for a minute then.
 *
 * @param {import('@playwright/test').Page} page
 */
export async function signInAsAdmin(page) {
  const deadline = Date.now() + 60_000;
  let last = '';
  while (Date.now() < deadline) {
    const response = await page.request.post(`${BASE_PATH}/api/auth/local/login`, {
      data: ADMIN
    });
    if (response.status() === 200) return;
    last = `HTTP ${response.status()}`;
    if (![502, 503, 504].includes(response.status())) break;
    await page.waitForTimeout(1_500);
  }
  throw new Error(`Admin login failed: ${last}`);
}

/**
 * Create a project, mock iFinder and the batch add for it, and open its page.
 *
 * @param {import('@playwright/test').Page} page - Signed in as an admin.
 * @param {Object} [options]
 * @param {Object<string, string>} [options.failing] - documentId → skipped code: the batch
 *   skips these (once each), so the review shows a partial outcome and "Retry failed" adds them.
 * @param {Object} [options.errors] - Passed to `mockIFinderBrowser` (e.g. `{ search: 'service-unavailable' }`).
 * @returns {Promise<{projectId: string, path: string, added: Object[], requests: Object,
 *   deleted: string[], openBrowser: () => Promise<import('@playwright/test').Locator>,
 *   dispose: () => Promise<void>}>}
 */
export async function openProjectWithIFinder(page, { failing = {}, errors = {} } = {}) {
  await page.addInitScript(() => {
    window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
  });
  const features = await (await page.request.get(`${BASE_PATH}/api/admin/features`)).json();
  const wasOn = features.features?.find(feature => feature.id === 'userProjects')?.enabled;
  if (wasOn !== true) {
    await page.request.put(`${BASE_PATH}/api/admin/features`, { data: { userProjects: true } });
  }
  const created = await page.request.post(`${BASE_PATH}/api/projects`, {
    data: { name: 'iFinder browser check', instructions: 'Answer briefly.' }
  });
  expect(created.status(), await created.text()).toBe(201);
  const projectId = (await created.json()).id;

  const added = [];
  const deleted = [];
  const stillFailing = { ...failing };
  let sequence = 0;

  const { requests } = await mockIFinderBrowser(page, {
    errors,
    answers: {
      addItems: body => {
        const items = [];
        const skipped = [];
        for (const item of body.items) {
          const { documentId } = item.ref;
          if (stillFailing[documentId]) {
            skipped.push({ documentId, code: stillFailing[documentId] });
            delete stillFailing[documentId];
            continue;
          }
          sequence += 1;
          items.push({
            id: `itm_e2e${String(sequence).padStart(4, '0')}`,
            kind: 'ifinder-document',
            name: HITS.get(documentId)?.title ?? documentId,
            ref: item.ref,
            storage: 'link',
            pinned: false,
            status: 'ready',
            error: null,
            provenance: { origin: 'linked', source: { site: 'iFinder' } },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });
        }
        added.push(...items);
        return {
          status: items.length > 0 ? 201 : 200,
          json: {
            items,
            added: items.map(item => item.ref.documentId),
            alreadyMember: [],
            skipped
          }
        };
      }
    }
  });

  const projectPath = `${BASE_PATH}/api/projects/${projectId}`;
  // The project as the server holds it, with the items the mocked E5 added.
  await page.route(
    url => url.pathname === projectPath,
    async route => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const project = await response.json();
      return route.fulfill({
        response,
        json: {
          ...project,
          items: [...(project.items ?? []), ...added],
          usage: { ...project.usage, items: (project.usage?.items ?? 0) + added.length }
        }
      });
    }
  );
  // Undo: the items the mocked E5 added are removed here, not on the server.
  await page.route(
    url => url.pathname.startsWith(`${projectPath}/items/`),
    route => {
      const itemId = decodeURIComponent(route.request().url().split('/items/')[1].split('?')[0]);
      const index = added.findIndex(item => item.id === itemId);
      if (route.request().method() !== 'DELETE' || index < 0) return route.fallback();
      added.splice(index, 1);
      deleted.push(itemId);
      return route.fulfill({ status: 204, body: '' });
    }
  );

  const path = `${BASE_PATH}/projects/${projectId}`;
  await page.goto(path);
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();

  return {
    projectId,
    path,
    added,
    deleted,
    requests,
    /** Open the add dialog on the iFinder tab through the empty-project tile. */
    async openBrowser() {
      await page.getByRole('button', { name: 'Search iFinder' }).click();
      const dialog = page.getByRole('dialog', { name: /^Add documents to/ });
      await expect(
        dialog.getByRole('searchbox', { name: 'Search documents in iFinder' })
      ).toBeVisible();
      return dialog;
    },
    async dispose() {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.request.delete(projectPath);
      if (wasOn !== true) {
        await page.request.put(`${BASE_PATH}/api/admin/features`, {
          data: { userProjects: false }
        });
      }
    }
  };
}

/**
 * Press Tab (or Shift+Tab) until `target` has focus: a keyboard-only way to a
 * control whose distance in the Tab order depends on the layout.
 *
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} target
 * @param {{max?: number, backwards?: boolean}} [options]
 */
export async function tabTo(page, target, { max = 40, backwards = false } = {}) {
  for (let step = 0; step < max; step += 1) {
    if (await target.evaluate(node => node === document.activeElement).catch(() => false)) return;
    await page.keyboard.press(backwards ? 'Shift+Tab' : 'Tab');
  }
  await expect(target).toBeFocused();
}
