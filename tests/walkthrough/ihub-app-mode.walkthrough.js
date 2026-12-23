// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, request as playwrightRequest, test } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough } from './kit.js';

/**
 * `<ihub-app mode="…">` in a host page (#4621): the element shows iHub, sign-in
 * included, in the colour scheme the page asks for, whatever the system prefers.
 *
 * The journey builds the package (a few seconds) into a temporary directory and
 * serves it with a small portal page from another port of localhost, as a host
 * application does: another origin, the same site, so the session cookie works.
 * It allows that origin under Admin → CORS through the API, and the cleanup puts
 * the setting back.
 */

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client');
const HOST_PORT = Number(process.env.E2E_WALKTHROUGH_ELEMENT_HOST_PORT) || 5988;
const HOST = `http://localhost:${HOST_PORT}`;
const IHUB = `http://localhost:${Number(process.env.E2E_WALKTHROUGH_SERVER_PORT) || 3087}`;

const WHITE = 'rgb(255, 255, 255)';
const DARK_CARD = 'rgb(31, 41, 55)';

/** What the journey started or changed, for the cleanup. */
let hostServer;
let packageDir;
let storedCors;

/** Build the package as `npm run build:es` does, without touching packages/ihub-app/es. */
function buildPackage() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-app-walkthrough-'));
  const vite = path.join(clientDir, 'node_modules', 'vite', 'bin', 'vite.js');
  const build = spawnSync(
    process.execPath,
    [vite, 'build', '--config', 'vite.embed.config.js', '--outDir', outDir],
    { cwd: clientDir, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } }
  );
  if (build.status !== 0) {
    fs.rmSync(outDir, { recursive: true, force: true });
    throw new Error(`Building the package failed:\n${build.stderr}`);
  }
  return outDir;
}

/**
 * The portal page: a bar of its own and the element, in the scheme `?portalMode=` names. Not
 * `?mode=`: iHub reads that parameter itself, and the journey must show that the attribute works.
 */
function portalPage(mode) {
  const dark = mode === 'dark';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Portal</title>
<style>
  body { margin: 0; height: 100vh; display: grid; grid-template-columns: 220px 1fr;
         font-family: Arial, sans-serif; background: ${dark ? '#0b1220' : '#eef1f5'}; }
  header { display: flex; flex-direction: column; gap: 12px; padding: 24px 16px;
           background: ${dark ? '#1e293b' : '#ffffff'}; color: ${dark ? '#f1f5f9' : '#1e293b'};
           border-right: 1px solid ${dark ? '#334155' : '#d5dbe3'}; }
  ihub-app { display: block; height: 100vh; min-width: 0; }
</style>
<script type="module" src="/ihub-app/ihub-app.js"></script></head>
<body>
<header><strong>Company portal</strong><code>&lt;ihub-app mode="${mode}"&gt;</code></header>
<ihub-app api-base="${IHUB}" path="/apps" mode="${mode}"></ihub-app>
</body></html>`;
}

const CONTENT_TYPES = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.webp': 'image/webp'
};

/** Serve the portal page and, under `/ihub-app/`, the built package. */
function serveHost(dir) {
  const files = new Map(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => path.join(entry.parentPath, entry.name))
      .map(file => [`/ihub-app/${path.relative(dir, file).split(path.sep).join('/')}`, file])
  );
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, HOST);
    const file = files.get(decodeURIComponent(url.pathname));
    if (file) {
      const type = CONTENT_TYPES[path.extname(file)] || 'application/octet-stream';
      response.writeHead(200, { 'Content-Type': type });
      fs.createReadStream(file).pipe(response);
    } else if (url.pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(portalPage(url.searchParams.get('portalMode') === 'dark' ? 'dark' : 'light'));
    } else {
      response.writeHead(404).end();
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(HOST_PORT, 'localhost', () => resolve(server));
  });
}

/** Run `action` with an admin's API session of its own: the page stays signed out. */
async function asAdmin(action) {
  const api = await playwrightRequest.newContext({ baseURL: IHUB });
  try {
    const login = await api.post('/api/auth/local/login', { data: ADMIN });
    expect(login.ok(), 'sign in as admin').toBe(true);
    await action(api);
  } finally {
    await api.dispose();
  }
}

async function putCors(api, config) {
  const saved = await api.put('/api/admin/cors/config', { data: config });
  expect(saved.ok(), 'save the CORS settings').toBe(true);
}

const backgroundOf = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);

defineWalkthrough({
  name: 'ihub-app-mode',
  title: 'The ihub-app element in the colour scheme of its host page',
  user: null,
  cleanup: async () => {
    if (hostServer) {
      hostServer.closeAllConnections();
      await new Promise(resolve => hostServer.close(resolve));
      hostServer = undefined;
    }
    if (packageDir) {
      fs.rmSync(packageDir, { recursive: true, force: true });
      packageDir = undefined;
    }
    if (storedCors) {
      await asAdmin(api => putCors(api, storedCors));
      storedCors = undefined;
    }
  },
  journey: async ({ page, d }) => {
    test.slow();
    await asAdmin(async api => {
      const stored = await api.get('/api/admin/cors/config');
      expect(stored.ok(), 'read the CORS settings').toBe(true);
      storedCors = await stored.json();
      await putCors(api, { ...storedCors, origin: [...storedCors.origin, HOST] });
    });
    packageDir = buildPackage();
    hostServer = await serveHost(packageDir);

    const html = page.locator('html');
    const card = page.locator('ihub-app .ag-card');
    const username = page.locator('ihub-app .ag-input').first();
    const password = page.locator('ihub-app .ag-input[type="password"]');

    // Anonymous visitors may use the test server, so the sign-in opens from the panel.
    const openSignIn = async () => {
      const button = page.locator('ihub-app').getByRole('button', { name: 'Sign In', exact: true });
      await expect(button).toBeVisible({ timeout: 30_000 });
      // The sign-in's first check has ended: it hides the root, also a form opened meanwhile.
      await expect(page.locator('#auth-gate-root')).toHaveClass(/ag-hidden/);
      await d.click(button);
      await expect(username).toBeVisible();
    };

    // 1 · A light page on a dark system: the sign-in is light.
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`${HOST}/?portalMode=light`);
    await d.step(1, 'mode="light" on a dark system: a light sign-in');
    await openSignIn();
    await expect.poll(() => backgroundOf(card)).toBe(WHITE);
    await expect.poll(() => backgroundOf(username)).toBe(WHITE);
    await d.pause();
    await d.shot({
      slug: '01-sign-in-light',
      title: 'Light sign-in on a dark system',
      description:
        'The portal asks for the light scheme while the operating system is dark. The sign-in card and its fields are light, like the portal.'
    });

    // 2 · A dark page on a light system: the card and its fields are dark.
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(`${HOST}/?portalMode=dark`);
    await d.step(2, 'mode="dark" on a light system: a dark sign-in');
    await openSignIn();
    await expect.poll(() => backgroundOf(card)).toBe(DARK_CARD);
    await expect.poll(() => backgroundOf(username)).toBe(DARK_CARD);
    await d.pause();
    await d.shot({
      slug: '02-sign-in-dark',
      title: 'Dark sign-in on a light system',
      description:
        'The portal asks for the dark scheme while the operating system is light. The sign-in card and its fields are dark together.'
    });

    // 3 · The app after the sign-in keeps the scheme.
    await d.step(3, 'Sign in: the app is dark too');
    await d.type(username, USER.username);
    await d.type(password, USER.password);
    await d.click(page.locator('ihub-app .ag-btn-primary'));
    const app = page.locator('ihub-app .ihub-app-root');
    await expect(app.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    await expect(card).toBeHidden();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await d.pause();
    await d.shot({
      slug: '03-app-dark',
      title: 'The app in the dark scheme',
      description: 'After the sign-in, the apps page inside the portal is dark, like the portal.'
    });

    // 4 · The same element with mode="light".
    await d.step(4, 'mode="light": the same app in light');
    await page.goto(`${HOST}/?portalMode=light`);
    await expect(app.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    await expect(html).not.toHaveAttribute('data-theme', 'dark');
    await d.pause();
    await d.shot({
      slug: '04-app-light',
      title: 'The app in the light scheme',
      description: 'The portal now asks for the light scheme, and the same apps page is light.'
    });
  }
});
