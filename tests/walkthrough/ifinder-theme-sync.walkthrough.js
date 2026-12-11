// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin takes the colours of their iFinder straight from iFinder (#4233):
 * with the iFinder integration set up, Admin → UI Customization → Theme &
 * styles shows **Sync from iFinder**. **Sync now** fetches iFinder's colour
 * values, the box shows when iHub synced, and the apps page shows the
 * customer's green. Then iFinder is down: **Sync now** says why it failed,
 * and iHub keeps the colours of the last sync.
 *
 * iFinder is a small HTTP server of the journey on another port of localhost
 * (plain http, so the SSL whitelist does not apply). It serves
 * `GET /public-api/theme/api/v0/tokens` as iFinder 6.10 does
 * (`{ version: 1, tokens }`) and only with a bearer sign-in. The iFinder
 * integration is installed through the admin API with iHub's OIDC key pair
 * (nothing to upload); the cleanup removes it and puts the stored theme back.
 */

/** The stub iFinder: another port of the walkthrough stack's localhost. */
const IFINDER_PORT = Number(process.env.E2E_WALKTHROUGH_IFINDER_PORT) || 5987;
const IFINDER = `http://localhost:${IFINDER_PORT}`;
const TOKENS_PATH = '/public-api/theme/api/v0/tokens';

/** The customer's resolved iFinder colours, as iFinder serves them. */
const CUSTOMER_TOKENS = {
  '--ifs-primary-color': '#00704a',
  '--ifs-primary-color__hover': '#005c3d',
  '--ifs-primary-color__active': '#004d33',
  '--ifs-primary-color-light': '#e6f2ed',
  '--ifs-primary-color-light__active': '#c4e0d4',
  '--ifs-font-color__primary': '#00704a',
  '--ifs-grey__lightest': '#f3f5f4',
  '--ifs-font-color__dark': '#151a18',
  '--ifs-font-color__standard': '#38423e',
  '--ifs-border-color': '#dde3e0',
  '--ifs-control-border-color': '#66716c',
  '--ifs-font__standard': 'Lato, Arial, sans-serif',
  '--ifs-border-radius': '4px'
};

/** The customer's green, #00704a, as a browser reports it. */
const CUSTOMER_GREEN_RGB = 'rgb(0, 112, 74)';

/** The `theme` of `ui.json` before the journey changed it, for the cleanup. */
let storedTheme;
/** Whether the journey installed the iFinder integration, for the cleanup. */
let installedIfinder = false;
/** The running stub iFinder, closed by the step that takes it down or the cleanup. */
let ifinderServer;

/** The computed background colour of an element. */
const backgroundOf = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);

/**
 * Serve the stub iFinder's theme tokens on {@link IFINDER_PORT}. A request
 * without a bearer sign-in gets 401, as iFinder answers it.
 *
 * @returns {Promise<import('node:http').Server>}
 */
function serveIfinder() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, IFINDER);
    if (request.method !== 'GET' || url.pathname !== TOKENS_PATH) {
      response.writeHead(404, { 'Content-Type': 'application/json' });
      response.end('{"error":"not found"}');
      return;
    }
    if (!/^Bearer \S+/.test(request.headers.authorization || '')) {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      response.end('{"error":"unauthorized"}');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ version: 1, tokens: CUSTOMER_TOKENS }));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(IFINDER_PORT, 'localhost', () => resolve(server));
  });
}

/** Stop the stub iFinder, if it runs. */
async function stopIfinder() {
  if (!ifinderServer) return;
  const server = ifinderServer;
  ifinderServer = undefined;
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
}

/** Read `ui.json` through the admin API. */
async function readUiConfig(request) {
  const response = await request.get('/api/admin/ui/config');
  if (!response.ok()) throw new Error(`Reading the UI config failed: HTTP ${response.status()}`);
  return response.json();
}

/** Save `ui.json` through the admin API. */
async function saveUiConfig(request, config) {
  const saved = await request.post('/api/admin/ui/config', { data: { config } });
  if (!saved.ok()) throw new Error(`Saving the UI config failed: HTTP ${saved.status()}`);
}

/**
 * Put a theme back, the sync's status included. A save keeps the status the
 * server wrote in `theme.sync` whenever a `theme` is sent, so the theme is
 * removed first and then saved again as it was.
 *
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {Object|null} theme - The theme to store, or null for none
 */
async function restoreTheme(request, theme) {
  const config = await readUiConfig(request);
  delete config.theme;
  await saveUiConfig(request, config);
  if (theme !== null) await saveUiConfig(request, { ...config, theme });
}

defineWalkthrough({
  name: 'ifinder-theme-sync',
  title: 'Sync your colours from iFinder',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    await stopIfinder();
    if (installedIfinder) {
      const removed = await request.delete('/api/admin/integrations/installed/ifinder');
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Removing the iFinder integration failed: HTTP ${removed.status()}`);
      }
      installedIfinder = false;
    }
    // The play stopped before it read the theme, so it changed nothing.
    if (storedTheme === undefined) return;
    await restoreTheme(request, storedTheme);
    storedTheme = undefined;
  },
  journey: async ({ page, d, t }) => {
    const prefix = 'admin.ui.styles.ifinderSync';
    const stored = await readUiConfig(page.request);
    storedTheme = structuredClone(stored.theme ?? null);
    // Start from the IntraFind look without an import or an earlier sync.
    const start = { ...(storedTheme || {}), look: 'intrafind' };
    delete start.imported;
    delete start.sync;
    await restoreTheme(page.request, start);

    ifinderServer = await serveIfinder();
    const installed = await page.request.post('/api/admin/integrations/installed', {
      data: {
        id: 'ifinder',
        definition: 'com.intrafind/ifinder',
        enabled: true,
        values: {
          baseUrl: IFINDER,
          authMode: 'ihubSigned',
          useOidcKeyPair: true,
          defaultSearchProfile: 'searchprofile-standard'
        },
        auth: { mode: 'none' }
      }
    });
    expect(installed.status(), `install the iFinder integration: ${await installed.text()}`).toBe(
      201
    );
    installedIfinder = true;

    // 1 · Theme & styles: the sync box, with iFinder set up.
    await page.goto('/admin/ui?tab=styles');
    const box = page.getByTestId('ifinder-theme-sync');
    // The admin pages load their code on demand; a cold start takes a while.
    await expect(box).toBeVisible({ timeout: 20_000 });
    await d.step(1, 'Theme & styles: Sync from iFinder');
    await expect(box.getByRole('heading', { name: t(`${prefix}.title`) })).toBeVisible();
    await expect(box.getByTestId('ifinder-sync-status')).toHaveCount(0);
    const syncNow = box.getByTestId('ifinder-sync-now');
    await expect(syncNow).toHaveText(t(`${prefix}.now`));
    await box.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(box);
    await d.pause();
    await d.shot({
      slug: '01-sync-box',
      title: 'Sync from iFinder in Theme & styles',
      description:
        'With the iFinder integration set up, Theme & styles shows Sync from iFinder: the switch for the daily sync and Sync now. Nothing is synced yet.'
    });

    // 2 · Sync now: iHub fetches the colours and shows when it synced.
    await d.step(2, 'Sync now');
    await d.click(syncNow);
    const status = box.getByTestId('ifinder-sync-status');
    await expect(status).toBeVisible({ timeout: 20_000 });
    const synced = (await readUiConfig(page.request)).theme;
    expect(synced.imported.source).toBe('ifinder-sync');
    expect(synced.imported.tokens['--if-primary']).toBe('#00704a');
    expect(synced.sync.lastStatus).toBe('synced');
    const count = Object.keys(synced.imported.tokens).length;
    await expect(status).toContainText(t(`${prefix}.syncedCount`, { count }));
    await expect(box.getByTestId('ifinder-sync-error')).toHaveCount(0);
    await d.point(status);
    await d.pause();
    await d.shot({
      slug: '02-synced',
      title: 'The colours are synced',
      description: `The box says when iHub synced from iFinder and that ${count} values are in use. The page needs no Save: the synced colours apply at once.`
    });

    // 3 · The apps page in the synced colours.
    await d.step(3, 'The apps page in iFinder’s colours');
    await page.goto('/apps');
    const newChat = page
      .getByRole('link', { name: t('sidebar.newChat'), exact: true })
      .filter({ visible: true })
      .first();
    await expect(newChat).toBeVisible();
    const dark = await page.evaluate(() => document.documentElement.dataset.theme === 'dark');
    // The primary applies in both modes; dark mode keeps its own page colours.
    await expect.poll(() => backgroundOf(newChat)).toBe(CUSTOMER_GREEN_RGB);
    await d.point(newChat);
    await d.pause();
    await d.shot({
      slug: '03-apps',
      title: 'The apps page in the synced colours',
      description: dark
        ? 'In dark mode New chat and the active marker use the green synced from iFinder; page and text keep iHub’s dark colours, because iFinder has no dark mode.'
        : 'New chat, the active marker and the tints use the green synced from iFinder, and text and borders its greys.'
    });

    // 4 · iFinder is down: the sync fails and the colours stay.
    await stopIfinder();
    await page.goto('/admin/ui?tab=styles');
    await expect(box).toBeVisible({ timeout: 20_000 });
    await d.step(4, 'iFinder is down: the colours stay');
    await box.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.click(syncNow);
    const error = box.getByTestId('ifinder-sync-error');
    await expect(error).toHaveText(t(`${prefix}.reason.unreachable`), { timeout: 20_000 });
    await expect(status).toContainText(t(`${prefix}.keptValues`));
    const kept = (await readUiConfig(page.request)).theme;
    expect(kept.sync.lastStatus).toBe('failed');
    expect(kept.sync.lastReason).toBe('unreachable');
    expect(kept.imported.tokens['--if-primary']).toBe('#00704a');
    await d.point(status);
    await d.pause();
    await d.shot({
      slug: '04-sync-failed',
      title: 'A failed sync keeps the last colours',
      description:
        'iFinder cannot be reached. The box says the last sync did not work and why, and that iHub keeps the colours of the last good sync, whose time it still shows.'
    });
  }
});
