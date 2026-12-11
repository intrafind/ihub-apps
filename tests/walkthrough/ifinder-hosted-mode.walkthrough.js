// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import { expect, test } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * iHub inside iFinder (#4226, #4227): a mock iFinder page frames iHub the way
 * iFinder 6.10 does (`?embed=true&mode=family&sidebar=true&header=false&
 * hostTheme=1&hostOrigin=<iFinder>`) and plays iFinder's side of the host theme
 * bridge: on iHub's `ready` it sends the computed values of its `--ifs-*`
 * tokens, and sends them again when its styling changes.
 *
 * The mock page is served by a small HTTP server of the journey on another port
 * of localhost (another origin, the same site, so the sign-in cookie still
 * reaches the frame). A page fulfilled by `page.route()` would not do: Chromium
 * counts it as public and refuses to frame localhost from it (local network
 * access checks). Its customer colour is
 * a petrol blue; the journey then changes it to a wine red, as an iFinder admin
 * changing the theme would. The allowed host is set under Admin → Integrations
 * → iHub in another site through the API, and the cleanup puts it back.
 */

/** The mock iFinder: another port of the walkthrough stack's localhost. */
const HOST_PORT = Number(process.env.E2E_WALKTHROUGH_HOST_PORT) || 5986;
const HOST = `http://localhost:${HOST_PORT}`;

/** The customer colours, and how a browser reports them. */
const PETROL = '#0f5b8c';
const PETROL_RGB = 'rgb(15, 91, 140)';
const WINE = '#8a1538';
const WINE_RGB = 'rgb(138, 21, 56)';

/** The questions of the journey, in the language of the look. */
const QUESTIONS = {
  en: 'Summarise the travel policy for me',
  de: 'Fasse mir die Reiserichtlinie zusammen'
};

/** The mock iFinder's own texts. */
const HOST_TEXTS = {
  en: { search: 'Search', apps: 'Search, Favourites, iHub, Settings', placeholder: 'Search…' },
  de: { search: 'Suche', apps: 'Suche, Favoriten, iHub, Einstellungen', placeholder: 'Suchen…' }
};

/** The embed settings before the journey changed them, for the cleanup. */
let storedEmbedAuth;

/** The computed background colour of an element. */
const backgroundOf = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);

/**
 * The mock iFinder page: an app bar and a top bar in the customer colour, and
 * the iHub view. Its script is iFinder's side of the protocol, reduced to what
 * the journey needs.
 *
 * @param {string} ihubOrigin
 * @param {'en'|'de'} language
 * @returns {string}
 */
function mockIfinder(ihubOrigin, language) {
  const texts = HOST_TEXTS[language];
  const src = `${ihubOrigin}/apps/chat?embed=true&mode=family&sidebar=true&header=false&footer=false&language=${language}&hostTheme=1&hostOrigin=${encodeURIComponent(HOST)}`;
  return `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>iFinder</title>
<style>
  :root {
    --ifs-primary-color: ${PETROL};
    --ifs-primary-color-light: color-mix(in srgb, var(--ifs-primary-color) 10%, white);
    --ifs-page-color-background: #ffffff;
    --ifs-grey__lightest: #f4f5f6;
    --ifs-font-color__standard: #3e444c;
    --ifs-font-color__dark: #14171a;
    --ifs-border-color: #e1e3e5;
    --ifs-control-border-color: #6a727c;
    --ifs-focus-color: #1b7298;
    --ifs-font__standard: Lato, Arial, sans-serif;
    --ifs-border-radius: 6px;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Lato, Arial, sans-serif; color: var(--ifs-font-color__standard);
         display: grid; grid-template: 56px 1fr / 64px 1fr; height: 100vh; }
  header { grid-column: 1 / 3; display: flex; align-items: center; gap: 16px; padding: 0 16px;
           background: var(--ifs-primary-color); color: #fff; }
  header strong { font-size: 20px; letter-spacing: .5px; }
  header .search { flex: 1; max-width: 520px; height: 34px; border-radius: 6px; border: 0;
                   padding: 0 12px; font: inherit; }
  nav { background: #fff; border-right: 1px solid var(--ifs-border-color); display: flex;
        flex-direction: column; align-items: center; gap: 12px; padding-top: 12px; }
  nav span { width: 36px; height: 36px; border-radius: 6px; background: var(--ifs-grey__lightest); }
  nav span.active { background: var(--ifs-primary-color); }
  iframe { border: 0; width: 100%; height: 100%; display: block; }
  @media (max-width: 600px) {
    body { grid-template: 56px 1fr / 1fr; }
    nav { display: none; }
    header { grid-column: 1; }
    header .search { min-width: 0; }
  }
</style></head>
<body>
<header><strong>iFinder</strong><input class="search" aria-label="${texts.search}" placeholder="${texts.placeholder}"></header>
<nav aria-label="${texts.apps}"><span></span><span></span><span class="active"></span><span></span></nav>
<iframe id="ihub" title="iHub" src="${src}"></iframe>
<script>
  const IHUB = ${JSON.stringify(ihubOrigin)};
  const KEYS = ['--ifs-primary-color', '--ifs-primary-color-light', '--ifs-page-color-background',
    '--ifs-grey__lightest', '--ifs-font-color__standard', '--ifs-font-color__dark',
    '--ifs-border-color', '--ifs-control-border-color', '--ifs-focus-color',
    '--ifs-font__standard', '--ifs-border-radius'];
  const frame = document.getElementById('ihub');
  const send = () => {
    const style = getComputedStyle(document.documentElement);
    const tokens = {};
    for (const key of KEYS) {
      const value = style.getPropertyValue(key).trim();
      if (value) tokens[key] = value;
    }
    frame.contentWindow.postMessage(
      { type: 'ihub:host-theme', version: 1, colorScheme: 'light', enhancedAccessibility: false, tokens },
      IHUB
    );
  };
  window.addEventListener('message', event => {
    if (event.source === frame.contentWindow && event.origin === IHUB &&
        event.data && event.data.type === 'ihub:host-theme-ready' && event.data.version === 1) send();
  });
  // The iFinder admin changes the theme: iFinder notices and sends again.
  window.changeCustomerColour = colour => {
    document.documentElement.style.setProperty('--ifs-primary-color', colour);
    send();
  };
</script>
</body></html>`;
}

/**
 * Serve the mock iFinder page on {@link HOST_PORT}.
 *
 * @param {string} html
 * @returns {Promise<import('node:http').Server>}
 */
function serveHost(html) {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(HOST_PORT, 'localhost', () => resolve(server));
  });
}

/** The running mock iFinder, closed by the cleanup. */
let hostServer;

/** Save the settings of Admin → Integrations → iHub in another site. */
async function putEmbedAuth(request, body) {
  const response = await request.put('/api/admin/embed-auth/config', { data: body });
  if (!response.ok())
    throw new Error(`Saving the embed settings failed: HTTP ${response.status()}`);
}

defineWalkthrough({
  name: 'ifinder-hosted-mode',
  title: 'iHub inside iFinder keeps its chat panel and takes iFinder’s colours',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    if (hostServer) {
      await new Promise(resolve => hostServer.close(resolve));
      hostServer = undefined;
    }
    const chats = await request.get('/api/chats');
    if (chats.ok()) {
      const { items } = await chats.json();
      for (const chat of items) {
        const deleted = await request.delete(`/api/chats/${chat.id}`);
        if (!deleted.ok() && deleted.status() !== 404) {
          throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
        }
      }
    }
    if (storedEmbedAuth === undefined) return;
    await putEmbedAuth(request, {
      enabled: storedEmbedAuth.enabled,
      allowedHostOrigins: storedEmbedAuth.allowedHostOrigins,
      hostTheme: storedEmbedAuth.hostTheme
    });
    storedEmbedAuth = undefined;
  },
  journey: async ({ page, d, look, t }) => {
    const stored = await page.request.get('/api/admin/embed-auth/config');
    expect(stored.ok(), 'read the embed settings').toBe(true);
    storedEmbedAuth = await stored.json();
    await putEmbedAuth(page.request, {
      enabled: true,
      allowedHostOrigins: [HOST],
      hostTheme: 'follow'
    });
    const ihubOrigin = new URL(test.info().project.use.baseURL).origin;
    hostServer = await serveHost(mockIfinder(ihubOrigin, look.language));

    // 1 · iHub inside iFinder: the chat panel without iHub's own header and account.
    await page.goto(`${HOST}/`);
    const frame = page.frameLocator('#ihub');
    await expect(frame.locator('html')).toHaveAttribute('data-host-theme', '', {
      timeout: 30_000
    });
    const input = frame.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable({ timeout: 20_000 });
    await d.step(1, 'iHub inside iFinder keeps its chat panel');
    let newChat;
    if (look.isMobile) {
      // On a phone the panel is a drawer behind the menu button.
      await d.click(frame.getByRole('button', { name: t('sidebar.openMenu') }));
      newChat = frame
        .getByRole('dialog', { name: t('sidebar.navigation') })
        .getByRole('link', { name: t('sidebar.newChat'), exact: true });
    } else {
      newChat = frame.getByRole('link', { name: t('sidebar.newChat'), exact: true }).first();
    }
    await expect(newChat).toBeVisible();
    await expect.poll(() => backgroundOf(newChat)).toBe(PETROL_RGB);
    await expect(frame.getByRole('button', { name: new RegExp(t('auth.userMenu')) })).toHaveCount(
      0
    );
    await d.point(newChat);
    await d.pause();
    await d.shot({
      slug: '01-hosted-mode',
      title: 'iHub inside iFinder, with its chat panel',
      description:
        'The mock iFinder shows iHub in its iHub view. iHub keeps its chat panel with New chat, the apps and the recent chats, but shows no header, logo or account menu of its own: iFinder’s bars have them. New chat is in iFinder’s petrol blue.'
    });
    if (look.isMobile) {
      await page.keyboard.press('Escape');
      await expect(newChat).toBeHidden();
    }

    // 2 · A chat: the answer next to iFinder's colour.
    await d.step(2, 'A chat answer in iFinder’s colours');
    const question = QUESTIONS[look.language];
    await d.type(input, question);
    await d.click(frame.getByRole('button', { name: t('common.send'), exact: true }));
    const answer = frame
      .getByText(`E2E reply to: ${question} (turn 1)`)
      .filter({ visible: true })
      .first();
    await expect(answer).toBeVisible({ timeout: 30_000 });
    await d.pause();
    await d.shot({
      slug: '02-answer',
      title: 'An answer inside iFinder',
      description:
        'The question and the answer in iHub, framed by iFinder. The panel’s New chat button and the active chat take iFinder’s petrol blue, and the text uses iFinder’s font and greys.'
    });

    // 3 · The iFinder admin changes the customer colour: iHub follows without a reload.
    await d.step(3, 'iFinder changes its colour; iHub follows');
    await page.evaluate(colour => window.changeCustomerColour(colour), WINE);
    if (look.isMobile) {
      await d.click(frame.getByRole('button', { name: t('sidebar.openMenu') }));
    }
    await expect.poll(() => backgroundOf(newChat)).toBe(WINE_RGB);
    await expect(answer).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-host-colour-changed',
      title: 'iHub follows a new iFinder colour',
      description:
        'iFinder’s colour changed to wine red. Its bars and the embedded iHub change together, without a reload: New chat turns wine red, and the chat and the answer stay where they were.'
    });
  }
});
