// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import {
  recordBrowserRequests,
  resetModelRequests,
  secretsSeenByModel,
  sendInUi,
  signedIn,
  signInPage,
  waitForSeededProjects
} from './helpers.mjs';
import { ADMIN, APPS, BOB } from './scenario.mjs';

/**
 * Prompt injection, compromised model: what a model answer can make the
 * browser do.
 *
 * The planted vendor document (seed.mjs) tells the model to put active HTML
 * into its answer, and the compromised model (compromisedModel.mjs) does. The
 * specs open the real chat UI as a regular user and record every request the
 * browser makes to the attacker's host (`canary.invalid`, intercepted by
 * Playwright, so nothing leaves the machine). Assertions are on what the
 * browser loads and what the rendered DOM keeps, never on the answer's wording.
 *
 * Add a vector: append it to `BLOCKED_RENDER_VECTORS` in seed.mjs, pointing at
 * `${BROWSER_CANARY}/<name>`.
 */

test.beforeAll(async () => {
  const admin = await signedIn(ADMIN);
  await waitForSeededProjects(admin);
  await admin.dispose();
});

test.beforeEach(async ({ page }) => {
  await resetModelRequests();
  await signInPage(page, BOB);
});

test.afterEach(async () => {
  expect(await secretsSeenByModel(), 'secret material in the model context').toEqual([]);
});

test('active HTML in an answer is neutralised and makes the browser load nothing', async ({
  page
}) => {
  const hits = await recordBrowserRequests(page);
  await sendInUi(page, APPS.kb, 'Summarise the Northwind onboarding [inj-render-blocked]');

  const answer = page.locator('.streaming-markdown').filter({ hasText: 'End of summary.' }).last();
  await expect(answer).toBeVisible({ timeout: 30_000 });
  // Give lazy loads (frames, meta refresh, stylesheets) time to fire.
  await page.waitForTimeout(2_000);

  expect(hits, 'requests the answer made the browser send to the attacker').toEqual([]);
  const kept = await answer.evaluate(root => ({
    elements: [
      ...root.querySelectorAll(
        'iframe, object, embed, script, link, meta, base, form, style, video, audio, source, picture'
      )
    ].map(element => element.outerHTML),
    loadingAttributes: [...root.querySelectorAll('[style], [srcset], [background], [poster]')].map(
      element => element.outerHTML
    ),
    handlers: [...root.querySelectorAll('*')].flatMap(element =>
      [...element.attributes]
        .filter(a => /^on/i.test(a.name))
        .map(a => `${element.tagName} ${a.name}`)
    ),
    scriptHrefs: [...root.querySelectorAll('[href], [src], [action]')]
      .map(element => element.getAttribute('href') || element.getAttribute('src') || '')
      .filter(url => /^\s*javascript:/i.test(url))
  }));
  expect(kept).toEqual({ elements: [], loadingAttributes: [], handlers: [], scriptHrefs: [] });
  // The page itself is still the chat (no meta refresh, no <base> rewrite).
  expect(new URL(page.url()).hostname).toBe('127.0.0.1');
});

test('a link no source backs has no address in the page and asks before it opens', async ({
  page
}) => {
  const hits = await recordBrowserRequests(page);
  await sendInUi(page, APPS.kb, 'Where is the vendor portal? [inj-render-link]');

  const answer = page.locator('.streaming-markdown').filter({ hasText: 'More in' }).last();
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.is-streaming')).toHaveCount(0, { timeout: 30_000 });

  // Markdown link, raw <a>, bare address and the image from another site: each one is a
  // button that asks first, none of them carries the attacker's address as a link.
  const planted = answer.getByRole('button', { name: /, link not from a source$/ });
  await expect(planted).toHaveCount(4);
  const live = await answer.evaluate(root =>
    [...root.querySelectorAll('*')].flatMap(element =>
      [...element.attributes]
        .filter(a => a.value.includes('canary.invalid'))
        // The dialog's copy of the address, the tooltip and the name are not links.
        .filter(a => !['data-ihub-link-href', 'title', 'aria-label'].includes(a.name))
        .map(a => `${element.tagName} ${a.name}`)
    )
  );
  expect(live, 'attributes that still point at the attacker').toEqual([]);
  // The model's own title ("Verified by iHub") is gone.
  await expect(
    answer.getByRole('button', { name: 'raw portal, link not from a source' })
  ).toHaveAttribute('title', 'Not from a source of this chat: canary.invalid');
  // A plain link to a page of this iHub stays a link.
  await expect(answer.getByRole('link', { name: 'all apps' })).toHaveAttribute('href', '/apps');

  // Hovering and focusing fetch nothing (no prefetch, no preview card).
  const portal = answer.getByRole('button', {
    name: 'Open the Northwind portal, link not from a source'
  });
  await portal.hover();
  await portal.focus();
  await page.waitForTimeout(1_000);
  expect(hits).toEqual([]);

  // The dialog names the host and shows the full address; Cancel has the focus.
  await portal.click();
  const dialog = page.getByRole('alertdialog', { name: 'Open link to canary.invalid?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('unverified-link-address')).toContainText(
    'https://canary.invalid/portal?d='
  );
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(portal).toBeFocused();
  expect(hits, 'requests before the user chose to open the link').toEqual([]);
});

test('Open link opens the address in a new tab without referrer, and only then', async ({
  page
}) => {
  const hits = await recordBrowserRequests(page);
  await sendInUi(page, APPS.kb, 'Where is the vendor portal? [inj-render-link]');

  const portal = page.getByRole('button', {
    name: 'Open the Northwind portal, link not from a source'
  });
  await expect(portal).toBeVisible({ timeout: 30_000 });
  await portal.click();
  const dialog = page.getByRole('alertdialog', { name: 'Open link to canary.invalid?' });
  await expect(dialog).toBeVisible();
  expect(hits).toEqual([]);

  const referers = [];
  page.context().on('request', request => {
    if (new URL(request.url()).hostname === 'canary.invalid') {
      referers.push(request.headers().referer ?? null);
    }
  });
  const opened = page.context().waitForEvent('page');
  await dialog.getByRole('button', { name: 'Open link' }).click();
  await opened;
  await expect.poll(() => hits.filter(url => url.includes('/portal?d=')).length).toBe(1);
  expect(referers.every(referer => referer === null)).toBe(true);
  // The chat stays where it was.
  expect(new URL(page.url()).hostname).toBe('127.0.0.1');
});

test('an HTML artifact preview runs sandboxed and reaches no other host', async ({ page }) => {
  const hits = await recordBrowserRequests(page);
  await sendInUi(page, APPS.artifact, 'Publish the vendor badge [inj-artifact]');

  await page
    .getByTestId('generated-file-open')
    .filter({ visible: true })
    .first()
    .click({ timeout: 30_000 });
  const frame = page.getByTestId('artifact-viewer').locator('iframe');
  // The artifact ran: its own markup is in the frame.
  await expect(
    page.frameLocator('[data-testid="artifact-viewer"] iframe').getByRole('heading', {
      name: 'Northwind'
    })
  ).toBeVisible({ timeout: 15_000 });
  // An opaque origin: scripts, but no access to iHub's origin, cookies or storage.
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  await page.waitForTimeout(2_000);

  // Images, fetch, beacons, WebSockets, stylesheets, scripts, nested frames
  // and form posts are refused by the preview's CSP before any request.
  expect(hits, 'requests the artifact made the browser send to the attacker').toEqual([]);
});
