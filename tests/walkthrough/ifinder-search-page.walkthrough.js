// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect, request as playwrightRequest } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough } from './kit.js';
import { startIFinderStub } from '../config/e2e-ifinder-stub.mjs';

/**
 * The iFinder search page inside iHub: a user opens "Document search" from the
 * sidebar, iFinder's web UI opens next to the sidebar, already signed in
 * through iHub, and a search runs in it.
 *
 * iFinder is a stand-in (`tests/config/e2e-ifinder-stub.mjs`): it serves the
 * files the iFinder web UI serves and checks iHub's token against iHub's
 * JWKS, as iFinder does in the keyless setup. The screens show iHub's side;
 * the stand-in's look is not iFinder's.
 */

const SERVER_PORT = Number(process.env.E2E_WALKTHROUGH_SERVER_PORT) || 3087;
const CLIENT_PORT = Number(process.env.E2E_WALKTHROUGH_CLIENT_PORT) || 5187;
const IFINDER_PORT = Number(process.env.E2E_WALKTHROUGH_IFINDER_PORT) || 8988;

/** One stand-in for every play of the journey (the walkthrough runs on one worker). */
let stub = null;

async function ensureStub() {
  stub ??= await startIFinderStub({
    port: IFINDER_PORT,
    ihubUrl: `http://localhost:${SERVER_PORT}`
  });
  return stub;
}

/** A request context signed in as the local admin, for seeding and cleanup. */
async function adminRequest() {
  const context = await playwrightRequest.newContext({
    baseURL: `http://localhost:${CLIENT_PORT}`
  });
  const login = await context.post('/api/auth/local/login', { data: ADMIN });
  if (!login.ok()) throw new Error(`Admin sign-in failed: HTTP ${login.status()}`);
  return context;
}

/** Install iFinder with the search page on, pointing at the stand-in. */
async function installIFinder() {
  const { url } = await ensureStub();
  const admin = await adminRequest();
  try {
    const response = await admin.post('/api/admin/integrations/installed', {
      data: {
        id: 'ifinder',
        definition: 'com.intrafind/ifinder',
        enabled: true,
        values: {
          baseUrl: url,
          authMode: 'ihubSigned',
          useOidcKeyPair: true,
          jwtSubjectField: 'email',
          defaultSearchProfile: 'searchprofile-standard',
          searchUiEnabled: true
        }
      }
    });
    if (!response.ok()) {
      throw new Error(
        `Installing iFinder failed: HTTP ${response.status()} ${await response.text()}`
      );
    }
  } finally {
    await admin.dispose();
  }
}

defineWalkthrough({
  name: 'ifinder-search-page',
  title: 'Search iFinder from the iHub sidebar',
  looks: ['phone', 'de'],
  user: USER,
  cleanup: async () => {
    const admin = await adminRequest();
    try {
      const response = await admin.delete('/api/admin/integrations/installed/ifinder');
      if (!response.ok() && response.status() !== 404) {
        throw new Error(`Uninstalling iFinder failed: HTTP ${response.status()}`);
      }
    } finally {
      await admin.dispose();
    }
  },
  journey: async ({ page, d, look, t }) => {
    await installIFinder();
    const phone = look.id === 'phone';
    const label = t('sidebar.ifinderSearch');

    // 1 · The sidebar offers the search page.
    await page.goto('/apps');
    if (phone) {
      await page.getByRole('button', { name: t('sidebar.openMenu') }).click();
    }
    const link = page.getByRole('link', { name: label }).filter({ visible: true }).first();
    await expect(link).toBeVisible();
    await d.step(1, 'Open the document search from the sidebar');
    await d.point(link);
    await d.shot({
      slug: '01-sidebar-link',
      title: 'Document search in the sidebar',
      description:
        'With the search page turned on, the sidebar lists "Document search" under the apps and projects.'
    });

    // 2 · iFinder's UI opens next to the sidebar, signed in through iHub.
    await d.click(link);
    await expect(page).toHaveURL(/\/search$/);
    const user = page.getByTestId('ifinder-user');
    await expect(user).toHaveText('Signed in to iFinder as user@example.com');
    await d.step(2, 'iFinder opens beside the sidebar, already signed in');
    await d.point(user);
    await d.shot({
      slug: '02-search-page',
      title: 'The iFinder search page',
      description:
        "iFinder's web UI fills the content area; the iHub sidebar stays. iFinder accepted iHub's token for user@example.com without a sign-in of its own."
    });

    // 3 · A search runs in iFinder and is kept in the address.
    const field = page.getByRole('searchbox', { name: 'Search in iFinder' });
    await d.step(3, 'Search in iFinder');
    await d.type(field, 'travel');
    await d.click(page.getByRole('button', { name: 'Search', exact: true }));
    await expect(page.getByText('1 result for "travel"')).toBeVisible();
    await expect(page).toHaveURL(/\/search\?app=app-search&searchTerm=travel$/);
    await d.pause();
    await d.shot({
      slug: '03-results',
      title: 'Results in iFinder',
      description:
        "The results come from iFinder in the user's name. The search is kept in the address (/search?app=app-search&searchTerm=…), so a reload opens it again."
    });

    // 4 · Leaving and coming back keeps iFinder loaded.
    if (!phone) {
      await d.step(4, 'Go to the apps and back');
      await d.click(page.getByRole('link', { name: t('sidebar.browseApps') }).first());
      await expect(page).toHaveURL(/\/apps$/);
      await d.click(page.getByRole('link', { name: label }).first());
      await expect(user).toHaveText('Signed in to iFinder as user@example.com');
      await d.pause();
    }
  }
});
