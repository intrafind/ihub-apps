// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import { test, expect } from '@playwright/test';
import { DEMO_ADMIN } from '../config/demo-credentials.mjs';

/**
 * End-to-end: iHub inside iFinder (#4226, #4227).
 *
 * A host page, served by a small HTTP server of the test on another port of localhost (another
 * origin, the same site, so the sign-in cookie still reaches the frame), frames iHub the way iFinder 6.10
 * does: `?embed=true&mode=family&sidebar=true&header=false&hostTheme=1&hostOrigin=<host>`. It
 * answers iHub's `ready` with a theme and later changes `--ifs-primary-color`.
 *
 * Locked in here:
 * - the hosted mode keeps the chat panel (New chat) without iHub's account controls,
 * - the host's primary reaches "New chat" and the send button, and a change follows without a
 *   reload,
 * - a host whose origin is not allowed gets no `ready`, and a theme it sends anyway is ignored.
 *
 * `page.route()` cannot serve the host page: Chromium counts a fulfilled page as public and
 * refuses to frame localhost from it (local network access checks).
 *
 * The allowed host origin is set through Admin → Integrations → iHub in another site and put
 * back afterwards.
 */

const ADMIN = DEMO_ADMIN;
const ALLOWED_HOST = 'http://localhost:5999';
const OTHER_HOST = 'http://localhost:5998';
const NAVY = 'rgb(0, 53, 87)';
const WINE = 'rgb(138, 21, 56)';

/**
 * The host page: frames iHub and plays iFinder's side of the protocol.
 *
 * @param {string} ihubOrigin - The origin iHub runs on (the test's base URL).
 * @param {string} hostOrigin - The origin this page claims to be.
 * @returns {string}
 */
function hostPage(ihubOrigin, hostOrigin) {
  const src = `${ihubOrigin}/apps/chat?embed=true&mode=family&sidebar=true&header=false&footer=false&hostTheme=1&hostOrigin=${encodeURIComponent(hostOrigin)}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Host</title></head>
<body style="margin:0">
<iframe id="ihub" title="iHub" src="${src}" style="border:0;width:100vw;height:100vh"></iframe>
<script>
  const IHUB = ${JSON.stringify(ihubOrigin)};
  const frame = document.getElementById('ihub');
  window.theme = { '--ifs-primary-color': '#003557', '--ifs-border-radius': '6px' };
  window.readyCount = 0;
  window.send = () => frame.contentWindow.postMessage(
    { type: 'ihub:host-theme', version: 1, colorScheme: 'light', enhancedAccessibility: false, tokens: window.theme },
    IHUB
  );
  window.setPrimary = colour => {
    window.theme = { ...window.theme, '--ifs-primary-color': colour };
    window.send();
  };
  window.addEventListener('message', event => {
    if (event.source === frame.contentWindow && event.origin === IHUB &&
        event.data && event.data.type === 'ihub:host-theme-ready' && event.data.version === 1) {
      window.readyCount += 1;
      window.send();
    }
  });
</script>
</body></html>`;
}

test.describe('iHub inside iFinder: hosted mode and host theme', () => {
  test.describe.configure({ mode: 'serial' });

  /** The embed settings before this suite changed them. */
  let stored;
  /** The two host pages' servers. */
  const servers = [];

  test.beforeAll(async ({ baseURL }) => {
    // One project only: the suite changes the server-wide embed settings and binds the two host
    // ports, so a second project in parallel would race on both. Desktop chromium is the browser
    // the local network access note above is about; the mobile layout is not what this checks.
    // Skipped here, before the ports are bound, so the other projects never touch them.
    test.skip(test.info().project.name !== 'chromium', 'Runs in the chromium project only');
    const ihubOrigin = new URL(baseURL).origin;
    for (const host of [ALLOWED_HOST, OTHER_HOST]) {
      const html = hostPage(ihubOrigin, host);
      const server = http.createServer((request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(html);
      });
      // A port that is taken fails here, with its error, not later as a frame that never loads.
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(Number(new URL(host).port), 'localhost', () => {
          server.off('error', reject);
          resolve();
        });
      });
      servers.push(server);
    }
  });

  const putEmbedAuth = async (request, body) => {
    const response = await request.put('/api/admin/embed-auth/config', { data: body });
    expect(response.ok(), 'save the embed settings').toBeTruthy();
  };

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
    });
    const login = await page.request.post('/api/auth/local/login', { data: ADMIN });
    expect(login.ok(), 'sign in as the default admin').toBeTruthy();
    if (stored === undefined) {
      stored = await (await page.request.get('/api/admin/embed-auth/config')).json();
    }
    await putEmbedAuth(page.request, {
      enabled: true,
      allowedHostOrigins: [ALLOWED_HOST],
      hostTheme: 'follow'
    });
  });

  // An API request context, not a browser: a skipped project launches no browser at all.
  test.afterAll(async ({ playwright, baseURL }) => {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    if (!stored) return;
    const request = await playwright.request.newContext({ baseURL });
    const login = await request.post('/api/auth/local/login', { data: ADMIN });
    if (login.ok()) {
      await putEmbedAuth(request, {
        enabled: stored.enabled,
        allowedHostOrigins: stored.allowedHostOrigins,
        hostTheme: stored.hostTheme
      });
    }
    await request.dispose();
  });

  const backgroundOf = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);

  test('the allowed host: chat panel kept, colours followed live', async ({ page }) => {
    await page.goto(`${ALLOWED_HOST}/`);
    const frame = page.frameLocator('#ihub');
    await expect(frame.locator('html')).toHaveAttribute('data-host-theme', '', {
      timeout: 30_000
    });
    expect(await page.evaluate(() => window.readyCount)).toBe(1);

    // Hosted mode: the chat panel with New chat, no account controls.
    const newChat = frame.getByRole('link', { name: 'New chat', exact: true }).first();
    await expect(newChat).toBeVisible();
    await expect(frame.getByRole('button', { name: /User menu|Sign in/ })).toHaveCount(0);

    await expect.poll(() => backgroundOf(newChat)).toBe(NAVY);
    const input = frame.getByRole('textbox', { name: 'Type your message' });
    await input.fill('Hello from the host');
    const send = frame.getByRole('button', { name: 'Send', exact: true });
    const sendNavy = await backgroundOf(send);

    // The host changes its colour: iHub follows without a reload.
    await page.evaluate(() => window.setPrimary('#8a1538'));
    await expect.poll(() => backgroundOf(newChat)).toBe(WINE);
    await expect.poll(() => backgroundOf(send)).not.toBe(sendNavy);
    expect(await page.evaluate(() => window.readyCount)).toBe(1);
    await expect(input).toHaveValue('Hello from the host');
  });

  test('a host that is not allowed gets no ready and its theme is ignored', async ({ page }) => {
    await page.goto(`${OTHER_HOST}/`);
    const frame = page.frameLocator('#ihub');
    const newChat = frame.getByRole('link', { name: 'New chat', exact: true }).first();
    await expect(newChat).toBeVisible({ timeout: 30_000 });
    // The neutral wait ends after a second at the latest.
    await expect(frame.locator('html')).not.toHaveAttribute('data-host-theme-pending', '');
    const own = await backgroundOf(newChat);

    // The page sends its theme without being asked.
    await page.evaluate(() => window.send());
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.readyCount)).toBe(0);
    await expect(frame.locator('html')).not.toHaveAttribute('data-host-theme', '');
    expect(await backgroundOf(newChat)).toBe(own);
    expect(own).not.toBe(NAVY);
  });
});
