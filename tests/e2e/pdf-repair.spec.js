// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import { DEMO_ADMIN } from '../config/demo-credentials.mjs';
import {
  APP,
  offerRepairs,
  REPAIRS,
  reportWithPicture,
  withRepair
} from '../walkthrough/repairApp.js';

/**
 * The app "Repair PDFs for accessibility" against the real server: the AI-use
 * notice comes before the upload, and changes that are not saved are not lost
 * without a question. Both tests change settings of the whole platform.
 */
test.describe('The repair of PDF files', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
      window.sessionStorage.setItem('setup_skipped', '1');
    });
    const login = await page.request.post('/api/auth/local/login', { data: DEMO_ADMIN });
    expect(login.ok(), 'sign in as the default admin').toBe(true);
  });

  const requireNotice = async (request, enabled) => {
    const url = '/api/admin/configs/platform';
    const platform = await (await request.get(url)).json();
    platform.aiAcknowledgement = { ...platform.aiAcknowledgement, enabled, enforce: true };
    expect((await request.post(url, { data: platform })).ok(), 'set the notice').toBe(true);
  };

  test('asks for the AI notice before the upload, and uploads nothing without it', async ({
    page
  }) => {
    test.setTimeout(120_000);
    const { request } = page;
    const takeBack = await offerRepairs(request);
    await requireNotice(request, true);
    await request.delete('/api/admin/eu-ai-act/acknowledgements');
    const answers = [];
    page.on('response', response => {
      if (response.request().method() === 'POST' && response.url().endsWith(REPAIRS)) {
        answers.push(response.status());
      }
    });
    const choose = async () =>
      page.locator('input[type=file]').setInputFiles({
        name: 'Report.pdf',
        mimeType: 'application/pdf',
        buffer: await reportWithPicture()
      });
    try {
      await page.goto(`/apps/${APP}`);
      await expect(page.getByTestId('repair-drop-zone')).toBeVisible();
      await choose();
      const dialog = page.getByRole('dialog', { name: 'Notice: This platform uses AI' });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('repair-drop-zone')).toBeVisible();
      expect(answers).toEqual([]);

      await choose();
      await dialog.getByRole('button', { name: /^Accept/ }).click();
      await expect(page.getByTestId('repair-result')).toBeVisible({ timeout: 60_000 });
      expect(answers).toEqual([202]);
    } finally {
      const { items } = await (await request.get(REPAIRS)).json();
      for (const { id } of items) await request.delete(`${REPAIRS}/${id}`);
      await requireNotice(request, false);
      await takeBack(request);
    }
  });

  test('asks before changes are lost, whichever way the person leaves', async ({ page }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(20_000);
    await withRepair(page, async ({ list }) => {
      await page.goto(list);
      await page.getByRole('button', { name: 'Look at it: Report.pdf' }).click();
      await expect(page.getByTestId('repair-spoken-list')).toBeVisible();
      await page.getByRole('button', { name: 'Correct this page' }).click();
      const blocks = page.getByTestId('repair-block');
      await expect(blocks.first()).toBeVisible();
      const moved = await blocks.nth(1).locator('p').first().textContent();
      await page.getByRole('button', { name: 'Move block 2 up' }).click();
      await expect(blocks.first()).toContainText(moved);

      const question = page.getByRole('alertdialog', { name: 'Leave without saving?' });
      const stay = async () => {
        await question.getByRole('button', { name: 'Go on correcting' }).click();
        await expect(question).toHaveCount(0);
        await expect(blocks.first()).toContainText(moved);
      };
      const address = page.url();
      // The button of the page, the button of the browser, and a link of the sidebar.
      await page.getByTestId('accessibility-repair-app').locator('header button').first().click();
      await stay();
      await page.evaluate(() => window.history.back());
      await stay();
      await expect(page).toHaveURL(address);
      await page.locator('a[href$="/apps"]').filter({ visible: true }).first().click();
      await stay();
      await expect(page).toHaveURL(address);

      // A reload: the browser asks by itself.
      const asked = page.waitForEvent('dialog');
      // Not `page.reload()`: it waits for a load that never comes.
      await page.evaluate(() => setTimeout(() => window.location.reload(), 0));
      const dialog = await asked;
      expect(dialog.type()).toBe('beforeunload');
      await dialog.dismiss();
      await expect(blocks.first()).toContainText(moved);

      // And whoever wants to go goes.
      await page.evaluate(() => window.history.back());
      await question.getByRole('button', { name: 'Leave without saving' }).click();
      await expect(page.getByTestId('repair-result')).toBeVisible();
    });
  });
});
