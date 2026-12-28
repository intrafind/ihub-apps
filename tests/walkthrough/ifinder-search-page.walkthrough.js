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
 * JWKS, as iFinder does in the keyless setup. Like iFinder, it takes its
 * colours from `--ifs-*` variables on `:root` (its own blue by default), so
 * the screens show iHub's theme taking them over; otherwise its look is not
 * iFinder's.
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

/**
 * The search button's colour and iHub's primary colour, as the browser resolves
 * them. The button uses a variable the stand-in builds from
 * `--ifs-primary-color`, as iFinder's own stylesheet does.
 */
function buttonAndPrimaryColours(page) {
  return page.evaluate(() => {
    const button = document.querySelector('.ifs-stub-button');
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--if-primary)';
    document.body.append(probe);
    const primary = getComputedStyle(probe).backgroundColor;
    // The stand-in's own primary colour, a blue (iFinder's default green is
    // also the IntraFind look's primary, so it could not tell the two apart).
    probe.style.backgroundColor = '#0f4c81';
    const standInBlue = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { button: getComputedStyle(button).backgroundColor, primary, standInBlue };
  });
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
  title: 'Search iFinder with the app Document search',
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
    const label = look.id === 'de' ? 'Dokumentensuche' : 'Document search';

    // 1 · The search page is an app among the others.
    await page.goto('/apps');
    const link = page.getByRole('main').getByRole('link', { name: label }).first();
    await expect(link).toBeVisible();
    await link.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'Open the app Document search');
    await d.point(link);
    await d.shot({
      slug: '01-app',
      title: 'Document search among the apps',
      description:
        'With the search page turned on, "Document search" is an app like the others: on the apps page, in the sidebar and as a favourite.'
    });

    // 2 · iFinder's UI opens next to the sidebar, signed in through iHub.
    await d.click(link);
    await expect(page).toHaveURL(/\/apps\/document-search$/);
    const user = page.getByTestId('ifinder-user');
    await expect(user).toHaveText('Signed in to iFinder as user@example.com');
    // The page shows iHub's colours (the default), not the stand-in's blue.
    await expect(page.locator('html')).toHaveAttribute('data-ifs-colors', 'ihub');
    const colours = await buttonAndPrimaryColours(page);
    expect(colours.button).toBe(colours.primary);
    expect(colours.button).not.toBe(colours.standInBlue);
    // iFinder's app bar is fixed to the window's left edge on iFinder's own
    // page; here it sits next to the iHub sidebar and covers none of it.
    const placement = await page.evaluate(() => {
      const appBar = document.querySelector('ifs-app-bar').getBoundingClientRect();
      const sidebar = [...document.querySelectorAll('aside[data-f6-region="sidebar"]')].find(
        aside => aside.getBoundingClientRect().width > 0
      );
      if (!sidebar) return { appBarLeft: appBar.left, sidebarRight: 0, sidebarOnTop: true };
      const box = sidebar.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {
        appBarLeft: appBar.left,
        sidebarRight: box.right,
        sidebarOnTop: sidebar.contains(hit)
      };
    });
    expect(placement.sidebarOnTop).toBe(true);
    expect(placement.appBarLeft).toBeGreaterThanOrEqual(placement.sidebarRight);
    await d.step(2, 'iFinder opens beside the sidebar, already signed in');
    await d.point(user);
    await d.shot({
      slug: '02-search-page',
      title: 'The iFinder search page',
      description:
        "iFinder's web UI fills the content area; the iHub sidebar stays, and iFinder's app bar sits next to it instead of over it. iFinder accepted iHub's token for user@example.com without a sign-in of its own. It shows iHub's colours, not its own."
    });

    // 3 · A search runs in iFinder and is kept in the address.
    const field = page.getByRole('searchbox', { name: 'Search in iFinder' });
    await d.step(3, 'Search in iFinder');
    await d.type(field, 'travel');
    await d.click(page.getByRole('button', { name: 'Search', exact: true }));
    await expect(page.getByText('1 result for "travel"')).toBeVisible();
    await expect(page).toHaveURL(/\/apps\/document-search\?app=app-search&searchTerm=travel$/);
    await d.pause();
    await d.shot({
      slug: '03-results',
      title: 'Results in iFinder',
      description:
        "The results come from iFinder in the user's name. The search is kept in the address (/apps/document-search?app=app-search&searchTerm=…), so a reload opens it again."
    });

    // 4 · With the sidebar collapsed, its rail stays next to iFinder.
    if (!phone) {
      await d.step(4, 'Collapse the sidebar');
      await d.click(page.getByRole('button', { name: t('sidebar.collapse') }));
      const rail = page.locator('aside[data-f6-region="sidebar"]').filter({ visible: true });
      await expect(rail).toHaveCount(1);
      const railBox = await rail.boundingBox();
      const appBarBox = await page.locator('ifs-app-bar').boundingBox();
      expect(appBarBox.x).toBeGreaterThanOrEqual(railBox.x + railBox.width);
      await d.pause();
      await d.shot({
        slug: '04-collapsed-sidebar',
        title: 'The collapsed sidebar next to iFinder',
        description:
          "Collapsed, the iHub sidebar keeps its rail of buttons on the left. iFinder's app bar and results move with it."
      });
      await d.click(page.getByRole('button', { name: t('sidebar.expand') }));
    }

    // 5 · Leaving and coming back keeps iFinder loaded.
    if (!phone) {
      await d.step(5, 'Go to the apps and back');
      await d.click(page.getByTestId('sidebar-all-apps').first());
      await expect(page).toHaveURL(/\/apps$/);
      // iHub's colours belong to the search page only.
      await expect(page.locator('html')).not.toHaveAttribute('data-ifs-colors', 'ihub');
      await d.click(page.getByRole('main').getByRole('link', { name: label }).first());
      await expect(user).toHaveText('Signed in to iFinder as user@example.com');
      await d.pause();
    }
  }
});
