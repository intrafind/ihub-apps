// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough, signInByApi } from './kit.js';

/**
 * Approval requests (`concepts/auto-model-routing-2026-12/`, "Review by an
 * admin"): the demo user's message with an IBAN and an invoice is blocked in
 * enforce mode; they ask an administrator to approve the model for the chat.
 * The admin reads the shared chat with the IBAN marked, downloads the invoice
 * and approves; the bell tells the user, whose click opens the chat; they send
 * again and the picked model answers.
 *
 * Routing is switched on the way an admin does it: `modelRouting.json` in enforce
 * mode and a clearance on the stub model with tools, then a cache refresh; the
 * notification center is switched on. All are put back afterwards.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONTENTS = path.join(ROOT, 'contents-e2e-walkthrough');
const ROUTING_FILE = path.join(CONTENTS, 'config', 'modelRouting.json');
const DEFAULT_ROUTING = path.join(ROOT, 'server', 'defaults', 'config', 'modelRouting.json');
const CLEARED_MODEL = path.join(CONTENTS, 'models', 'e2e-stub-tools.json');

const MESSAGES = {
  en: {
    iban: 'Please pay the invoice to DE02 1203 0000 0000 2020 51.',
    reason: 'The cloud model knows our invoice format.',
    file: 'Invoice 2026-118\nPlease transfer 1,250.00 EUR to DE02 1203 0000 0000 2020 51.\n'
  },
  de: {
    iban: 'Bitte überweise die Rechnung an DE02 1203 0000 0000 2020 51.',
    reason: 'Das Cloud-Modell kennt unser Rechnungsformat.',
    file: 'Rechnung 2026-118\nBitte überweisen Sie 1.250,00 EUR an DE02 1203 0000 0000 2020 51.\n'
  }
};

let savedRouting = null;
let savedModel = null;

async function refresh(request) {
  const response = await request.post('/api/admin/cache/_refresh');
  if (!response.ok()) throw new Error(`Refreshing the config failed: HTTP ${response.status()}`);
}

async function acceptDisclaimer(context) {
  const current = await context.request.get('/api/disclaimer/acknowledgements/me');
  if (!current.ok()) return;
  const { version, acknowledged } = await current.json();
  if (acknowledged || !version) return;
  await context.request.post('/api/disclaimer/acknowledgements/me', { data: { version } });
}

/** Enforce mode for every app, and the stub model with tools cleared for confidential data. */
async function switchOn(request) {
  savedRouting = fs.existsSync(ROUTING_FILE) ? fs.readFileSync(ROUTING_FILE, 'utf8') : null;
  savedModel = fs.readFileSync(CLEARED_MODEL, 'utf8');
  const routing = JSON.parse(fs.readFileSync(DEFAULT_ROUTING, 'utf8'));
  fs.writeFileSync(ROUTING_FILE, `${JSON.stringify({ ...routing, mode: 'enforce' }, null, 2)}\n`);
  const model = JSON.parse(savedModel);
  fs.writeFileSync(
    CLEARED_MODEL,
    `${JSON.stringify({ ...model, dataHandling: { maxSensitivity: 'confidential' } }, null, 2)}\n`
  );
  await refresh(request);
  const on = await request.put('/api/admin/features', { data: { notifications: true } });
  if (!on.ok()) throw new Error(`Switching notifications on failed: HTTP ${on.status()}`);
}

async function switchOff(request) {
  if (savedModel !== null) fs.writeFileSync(CLEARED_MODEL, savedModel);
  if (savedRouting !== null) fs.writeFileSync(ROUTING_FILE, savedRouting);
  else if (fs.existsSync(ROUTING_FILE)) fs.unlinkSync(ROUTING_FILE);
  savedModel = null;
  savedRouting = null;
  await refresh(request);
  await request.put('/api/admin/features', { data: { notifications: false } });
}

defineWalkthrough({
  name: 'model-routing-review',
  title: 'Ask an administrator to approve a model for a chat',
  looks: ['phone', 'dark', 'de'],
  user: USER,
  cleanup: async ({ request }) => {
    // The context's request carries the cookie of whoever signed in last.
    const context = { request };
    await signInByApi(context, USER);
    const response = await request.get('/api/chats');
    if (response.ok()) {
      const { items } = await response.json();
      await Promise.all(items.map(chat => request.delete(`/api/chats/${chat.id}`)));
    }
    const notifications = await request.get('/api/notifications?limit=100');
    if (notifications.ok()) {
      const { items = [] } = await notifications.json();
      await Promise.all(items.map(item => request.delete(`/api/notifications/${item.id}`)));
    }
    await signInByApi(context, ADMIN);
    await switchOff(request);
  },
  journey: async ({ page, d, look, t }) => {
    const context = page.context();
    await signInByApi(context, ADMIN);
    await switchOn(context.request);
    await signInByApi(context, USER);
    await acceptDisclaimer(context);

    const send = () => page.getByRole('button', { name: t('common.send'), exact: true });
    const dialog = page.getByTestId('model-clearance-dialog');
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    const text = MESSAGES[look.language].iban;
    const typeMessage = async () => {
      await page.waitForLoadState('networkidle');
      await expect(async () => {
        if ((await input.inputValue()) !== text) {
          await input.fill('');
          await d.type(input, text);
        }
        await expect(input).toHaveValue(text, { timeout: 1_000 });
      }).toPass({ timeout: 20_000 });
    };

    // The chat the request is for: nothing is stored yet, so its address does
    // not name it; the message is posted to it.
    let chatId = null;
    page.on('request', request => {
      const match = /\/api\/chats\/([^/?]+)\/messages/.exec(request.url());
      if (match && request.method() === 'POST') chatId = decodeURIComponent(match[1]);
    });

    // 1 · Blocked: the user asks for approval, with a reason. The message
    // carries an invoice, so the administrator can download it.
    await page.goto('/apps/file-analysis');
    await expect(input).toBeEditable();
    await d.step(1, 'Ask for approval');
    await page.waitForLoadState('networkidle');
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'invoice.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(MESSAGES[look.language].file, 'utf8')
      });
    await expect(page.getByText('invoice.txt').filter({ visible: true }).first()).toBeVisible({
      timeout: 15_000
    });
    await typeMessage();
    await expect(send()).toBeEnabled({ timeout: 15_000 });
    await d.click(send());
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await d.type(dialog.getByTestId('model-clearance-reason'), MESSAGES[look.language].reason);
    const ask = dialog.getByTestId('model-clearance-request-review');
    await d.point(ask);
    await d.pause();
    await d.shot({
      slug: '01-ask',
      title: 'Ask for approval',
      description:
        'The model is not approved for this chat. The user says why they need it; the dialog tells them that administrators read the chat and its files and that every view is recorded.'
    });
    await d.click(ask);
    await expect(dialog.getByTestId('model-clearance-review-requested')).toBeVisible({
      timeout: 30_000
    });
    await d.pause();
    await d.shot({
      slug: '02-requested',
      title: 'Approval requested',
      description:
        'Nothing was sent. The message is back in the box, and the user can withdraw the request.'
    });
    await d.click(dialog.getByTestId('model-clearance-edit'));
    await expect(input).toHaveValue(text);
    expect(chatId, 'the chat the message was posted to').toBeTruthy();

    // 2 · The admin reads the shared chat, with the IBAN marked, and approves.
    await d.step(2, 'An administrator reads the chat and approves');
    await signInByApi(context, ADMIN);
    await acceptDisclaimer(context);
    await page.goto('/admin/routing-reviews');
    await d.click(page.getByTestId('routing-review-row').first());
    const detail = page.getByTestId('routing-review-detail');
    await expect(detail.getByTestId('routing-review-transcript')).toBeVisible({ timeout: 30_000 });
    await expect(detail.locator('mark').first()).toBeVisible();
    const approve = detail.getByTestId('routing-review-approve');
    await approve.scrollIntoViewIfNeeded();
    await d.point(approve);
    await d.pause();
    await d.shot({
      slug: '03-review',
      title: 'The request',
      description:
        'The administrator sees the reason, the chat the user shared with the IBAN marked, and decides: approve for this chat, or reject with a reason.'
    });

    // The invoice the user attached: its text with the IBAN marked, and its original.
    const file = detail.locator('details').filter({ hasText: 'invoice.txt' }).first();
    await d.click(file.locator('summary'));
    const downloadButton = file.getByTestId('routing-review-file-download');
    await expect(downloadButton).toBeVisible();
    await d.point(downloadButton);
    await d.pause();
    await d.shot({
      slug: '04-file',
      title: 'The attached file',
      description:
        'Each attached file opens with its text and the IBAN marked. Download original saves the file the user attached; the download is recorded in the audit log.'
    });
    const [download] = await Promise.all([page.waitForEvent('download'), downloadButton.click()]);
    expect(download.suggestedFilename()).toBe('invoice.txt');

    await approve.scrollIntoViewIfNeeded();
    await d.click(approve);
    await expect(detail.getByTestId('routing-review-outcome')).toBeVisible();

    // 3 · The bell tells the user; the notification opens the chat.
    await d.step(3, 'The user is told');
    await signInByApi(context, USER);
    await page.goto('/apps');
    const bell = page.getByTestId('notification-bell').filter({ visible: true }).first();
    await expect(bell.getByTestId('notification-bell-dot')).toBeVisible({ timeout: 30_000 });
    await d.click(bell);
    const row = page.getByTestId('notification-panel').getByTestId('notification-row').first();
    await expect(row).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '05-notified',
      title: 'The user is told',
      description:
        'The bell has a dot: the model was approved for the chat. The notification opens the chat.'
    });
    await d.click(row.getByRole('link').first());
    await expect(page).toHaveURL(new RegExp(`/c/${encodeURIComponent(chatId)}`));

    // 4 · The user sends again: the picked model answers.
    await d.step(4, 'The user sends again');
    await expect(input).toBeEditable();
    await typeMessage();
    await d.click(send());
    const chip = page.getByTestId('answer-basis-chip').filter({ visible: true }).last();
    await expect(chip).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toBeHidden();
    await page.mouse.move(5, 5);
    await d.pause();
    await d.shot({
      slug: '06-answered',
      title: 'Approved for this chat',
      description: 'The message goes to the model the user picked; the approval covers this chat.'
    });
  }
});
