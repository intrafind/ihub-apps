// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A signed-in user confirms the disclaimer once for their account, not once
 * per browser, and the AI-use notice reads like iFinder's.
 *
 * Every page load here starts without the browser's own memory of the
 * disclaimer (the kit's "already acknowledged" flag is removed again), as in a
 * new browser or a private window: what keeps the popup away after the first
 * confirmation is the account. Each play publishes a disclaimer version of its
 * own, so the account has not confirmed it yet; the cleanup puts the disclaimer
 * back. The AI-use acknowledgement, off in the end-to-end contents, is switched
 * on and the admin's own confirmation removed, so the AI-use notice opens at
 * the first message, as on a fresh install; the cleanup switches it off again.
 */

const DISCLAIMER_KEY = 'ihub-disclaimer-acknowledged';

/** The disclaimer as it was before the play, restored by the cleanup. */
let original = null;

/** Plays so far: each play publishes a version of its own (2.0, 2.1, …). */
let plays = 0;

defineWalkthrough({
  name: 'disclaimer-per-account',
  title: 'Disclaimer: confirmed once per account; the AI-use notice in iFinder’s words',
  looks: ['de'],
  cleanup: async ({ request }) => {
    // The end-to-end contents switch the AI-use acknowledgement off (e2e-contents.mjs).
    const off = await request.patch('/api/admin/configs/platform', {
      data: { aiAcknowledgement: { enabled: false } }
    });
    if (!off.ok() && off.status() !== 401) {
      throw new Error(`Turning the AI-use acknowledgement off failed: HTTP ${off.status()}`);
    }
    if (!original) return;
    const restored = await request.put('/api/admin/ui/disclaimer', { data: original });
    if (!restored.ok())
      throw new Error(`Restoring the disclaimer failed: HTTP ${restored.status()}`);
    original = null;
  },
  journey: async ({ page, d, t, look }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(key => {
      window.sessionStorage.setItem('setup_skipped', '1');
      // After the kit's own script, which marks the disclaimer as seen in this browser.
      void Promise.resolve().then(() => {
        try {
          window.localStorage.removeItem(key);
        } catch {
          // about:blank has no storage.
        }
      });
    }, DISCLAIMER_KEY);

    const config = await page.request.get('/api/admin/ui/config');
    expect(config.ok()).toBe(true);
    original = (await config.json()).disclaimer;
    const version = `2.${plays++}`;
    const published = await page.request.put('/api/admin/ui/disclaimer', {
      data: { ...original, enabled: true, version }
    });
    expect(published.ok()).toBe(true);

    const on = await page.request.patch('/api/admin/configs/platform', {
      data: { aiAcknowledgement: { enabled: true, enforce: true } }
    });
    expect(on.ok()).toBe(true);
    const status = await page.request.get('/api/auth/status');
    const userId = (await status.json()).user?.id;
    expect(userId).toBeTruthy();
    const removed = await page.request.delete(
      `/api/admin/eu-ai-act/users/${encodeURIComponent(userId)}/acknowledgements`
    );
    expect([200, 204, 403, 404]).toContain(removed.status());

    // 1 · The disclaimer asks once.
    await page.goto('/apps');
    const popup = page.getByRole('alertdialog');
    await expect(popup).toBeVisible();
    const accept = popup.getByRole('button', { name: t('disclaimer.accept') });
    await d.step(1, 'Confirm the disclaimer once');
    await d.point(accept);
    await d.pause();
    await d.shot({
      slug: '01-disclaimer',
      title: 'The disclaimer at the first visit',
      description:
        'A signed-in user opens iHub and sees the disclaimer popup with its version. The confirmation is stored with the account.'
    });
    const stored = page.waitForResponse(
      response =>
        response.url().includes('/api/disclaimer/acknowledgements/me') &&
        response.request().method() === 'POST'
    );
    await d.click(accept);
    expect((await stored).status()).toBe(201);
    await expect(popup).toBeHidden();

    // 2 · A browser that does not remember it: the account does.
    const checked = page.waitForResponse(
      response =>
        response.url().includes('/api/disclaimer/acknowledgements/me') &&
        response.request().method() === 'GET'
    );
    await page.reload();
    const main = page.getByRole('main');
    await expect(main.getByRole('link', { name: 'Chat', exact: true })).toBeVisible();
    expect((await (await checked).json()).acknowledged).toBe(true);
    expect(await page.evaluate(() => window.localStorage.getItem('ihub-disclaimer-synced'))).toBe(
      '1'
    );
    await expect(popup).toBeHidden();
    await d.step(2, 'In another browser the disclaimer is not asked again');
    await d.pause();
    await d.shot({
      slug: '02-not-asked-again',
      title: 'No disclaimer in a new browser',
      description:
        'The page is loaded without the browser remembering the disclaimer, as in another browser or a private window. The account has confirmed it, so the popup stays away.'
    });

    // 3 · The AI-use notice before the first message, in iFinder's words.
    await d.step(3, 'The AI-use notice before the first message');
    await d.click(main.getByRole('link', { name: 'Chat', exact: true }));
    await expect(page).toHaveURL(/\/apps\/chat$/);
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.type(input, look.language === 'de' ? 'Hallo' : 'Hello');
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const notice = page.getByRole('dialog', { name: t('aiAcknowledgement.title') });
    await expect(notice).toBeVisible();
    await expect(
      notice.getByRole('button', { name: t('aiAcknowledgement.confirmAndSend') })
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-ai-use-notice',
      title: 'The AI-use notice',
      description:
        'Titled "Notice: This platform uses AI", with the intro and four rules of the iFinder notice, the confirmation sentence and "Accept and send".'
    });
    await d.click(notice.getByRole('button', { name: t('common.cancel'), exact: true }));
    await expect(notice).toBeHidden();
  }
});
