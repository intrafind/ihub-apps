// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { chatTurn, restartServer, serverStatus, signInPage, signedIn, stub } from './helpers.mjs';
import { ADMIN, MODELS, USER } from '../config/agents-scenario.mjs';

/**
 * Admin → Runs (`/admin/runs`, #3782) in a real browser against the real server:
 *
 * - a hung answer of e2e-user is a row of the page, its details name the server process in plain
 *   words, and the admin stops it by keyboard after a confirmation; the stop is in the audit log;
 * - with unattended runs paused on the page, "Run now" of a scheduled task waits, the pause is a
 *   card after a reload, and the run starts once the admin resumes;
 * - the page passes axe in light and dark with a row and with the details open.
 *
 * A chat answer is a stored run, and so a row of the page, only with `platform.runs.chatJobs` on,
 * which the seeded settings leave off: the spec starts the server once with it on, and once more
 * with the settings it found when it is done.
 */

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

/** Critical and serious axe violations of the page as it is now, as `rule: nodes` lines. */
async function blockingViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return results.violations
    .filter(v => v.impact === 'critical' || v.impact === 'serious')
    .map(v => `${v.id}: ${v.nodes.map(n => n.html).join(' | ')}`);
}

/** Open the Runs page as the admin, in `theme` ('light' or 'dark'). */
async function openRunsPage(page, { theme = 'light', search = '' } = {}) {
  await page.addInitScript(stored => {
    window.localStorage.setItem('ih-dark-mode', stored);
  }, theme);
  await signInPage(page, ADMIN);
  await page.goto(`/admin/runs${search}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
  const html = page.locator('html');
  if (theme === 'dark') await expect(html).toHaveAttribute('data-theme', 'dark');
  else await expect(html).not.toHaveAttribute('data-theme', 'dark');
}

/** The table row of the run of `chatId` (its chat id is shown in the row). */
const chatRow = (page, chatId) => page.getByRole('row').filter({ hasText: chatId });

/**
 * Starts an answer of e2e-user that hangs at the model stub until released, and waits until it
 * reached the stub.
 *
 * @returns {Promise<{chatId: string, turn: Promise<unknown>}>}
 */
async function startHungAnswer() {
  const user = await signedIn(USER);
  const key = `admin-runs-${crypto.randomUUID().slice(0, 8)}`;
  const chatId = `e2e-${crypto.randomUUID()}`;
  const turn = chatTurn(user, 'chat', `e2e-hang:${key}`, { chatId, modelId: MODELS.default });
  await expect
    .poll(async () => (await stub.stats()).hanging, {
      message: `the hang ${key} reaches the model stub`,
      timeout: 20_000
    })
    .toContain(key);
  return { chatId, turn };
}

/** Waits at most 20 s for `turn` to end; null when it did not. */
function endedWithin(turn) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(null), 20_000);
  });
  return Promise.race([turn, timeout]).finally(() => clearTimeout(timer));
}

/** Resume unattended runs through the API, whatever a failed test left behind. */
async function resumeUnattended() {
  const admin = await signedIn(ADMIN);
  await admin.post('/api/admin/runs/_resume');
}

test.describe('Admin → Runs', () => {
  let seeded;

  test.beforeAll(async () => {
    seeded = (await serverStatus()).overlay || {};
    const platform = seeded.platform || {};
    await restartServer({
      overlay: {
        ...seeded,
        platform: { ...platform, runs: { ...(platform.runs || {}), chatJobs: true } }
      }
    });
  });

  test.afterAll(async () => {
    await restartServer({ overlay: seeded });
  });

  test.afterEach(async () => {
    await stub.releaseAll();
    await resumeUnattended();
  });

  test(
    'a hung answer of e2e-user is listed, and the admin stops it by keyboard after a confirmation',
    { tag: '@gate' },
    async ({ page }) => {
      const { chatId, turn } = await startHungAnswer();

      await openRunsPage(page, { search: `?user=${USER.id}` });
      const row = chatRow(page, chatId);
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(USER.id);
      await expect(row).toContainText('Chat answer');
      await expect(row.getByTestId('run-state-badge')).toContainText('Running');

      // The page passes axe with the row on screen, and with the details open.
      expect(await blockingViolations(page)).toEqual([]);
      await row.getByRole('button', { name: 'Show details' }).focus();
      await page.keyboard.press('Enter');
      const drawer = page.getByRole('dialog', { name: 'Run details' });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByTestId('run-detail-picked-up-by')).toContainText('Server process');
      await expect(drawer.getByTestId('run-detail-times-started')).toHaveText(/Times started\s*1/);
      await expect(drawer.getByTestId('run-detail-runs-as')).toContainText(USER.id);
      await expect(drawer.getByTestId('run-detail-model')).toContainText(MODELS.default);
      await expect(drawer.getByTestId('run-detail-reserved-until')).toContainText(
        'another one takes the run over'
      );
      await expect(drawer).not.toContainText(/\b(jobs?|lease|workers?)\b/i);
      expect(await blockingViolations(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();

      // Stop by keyboard: Enter on Stop, Tab from Cancel to Stop run, Enter.
      await row.getByRole('button', { name: 'Stop run…' }).focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('alertdialog', { name: `Stop this run of ${USER.id}?` });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: 'Stop run' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toBeHidden();
      await expect(page.getByTestId('runs-notice')).toHaveText('The run was stopped.');

      const ended = await endedWithin(turn);
      expect(ended, 'the hung answer ended after the stop').toBeTruthy();

      // The row no longer runs and offers no stop.
      await expect
        .poll(
          async () => {
            await page.getByRole('button', { name: 'Refresh' }).click();
            return chatRow(page, chatId).getByTestId('run-state-badge').textContent();
          },
          { timeout: 20_000 }
        )
        .toContain('Stopped');
      await expect(chatRow(page, chatId).getByRole('button', { name: 'Stop run…' })).toHaveCount(0);

      // The stop is in the audit log with the admin, the run and whom it runs as.
      const admin = await signedIn(ADMIN);
      const list = await (await admin.get(`/api/admin/runs?user=${USER.id}`)).json();
      const runId = list.items.find(item => item.chatId === chatId)?.runId;
      expect(runId, 'the run of the chat is in the list').toBeTruthy();
      const audit = await (
        await admin.get(`/api/admin/audit-log?resource=run&resourceId=${encodeURIComponent(runId)}`)
      ).json();
      const entry = audit.items.find(item => item.summary === 'Admin stopped a run');
      expect(entry?.resourceId).toBe(runId);
      expect(entry.details.principalId).toBe(USER.id);
    }
  );

  test(
    'with unattended runs paused on the page, Run now waits until the admin resumes',
    { tag: '@gate' },
    async ({ page }) => {
      const marker = `admin-runs-pause-${crypto.randomUUID().slice(0, 8)}`;
      await openRunsPage(page, { search: '?kind=scheduled' });
      const card = page.getByTestId('unattended-pause-card');
      await expect(card).toHaveAttribute('data-paused', 'false');

      // Pause by keyboard, with no drain time.
      const drain = card.getByRole('spinbutton', { name: 'Drain time (minutes)' });
      await drain.fill('0');
      await card.getByRole('button', { name: 'Pause unattended runs…' }).focus();
      await page.keyboard.press('Enter');
      const pauseDialog = page.getByRole('alertdialog', { name: 'Pause unattended runs?' });
      await expect(pauseDialog).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(
        pauseDialog.getByRole('button', { name: 'Pause unattended runs' })
      ).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(pauseDialog).toBeHidden();
      await expect(card).toHaveAttribute('data-paused', 'true');

      // e2e-user starts a scheduled task with Run now.
      const user = await signedIn(USER);
      const created = await user.post('/api/scheduled-tasks', {
        data: {
          name: `Admin runs ${marker}`,
          instructions: `Say hello ${marker}`,
          appId: 'chat',
          modelId: MODELS.default,
          schedule: { type: 'manual' }
        }
      });
      expect(created.status(), await created.text()).toBe(201);
      const task = await created.json();
      try {
        const runNow = await user.post(`/api/scheduled-tasks/${task.id}/_run`);
        expect(runNow.status(), await runNow.text()).toBeLessThan(300);

        // After a reload the pause is still a card, and the run waits as paused.
        await page.reload();
        await expect(page.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
        await expect(card).toHaveAttribute('data-paused', 'true');
        await expect(card.getByTestId('unattended-pause-status')).toContainText('Paused since');
        const taskRow = page.getByRole('row').filter({ hasText: task.id });
        await expect(taskRow).toHaveCount(1);
        await expect(taskRow.getByTestId('run-state-badge')).toContainText('Paused');
        expect(await blockingViolations(page)).toEqual([]);
        // Nothing reached the model while paused.
        await page.waitForTimeout(3_000);
        expect(await stub.requests(marker)).toEqual([]);

        // Resume by keyboard; the run starts and finishes.
        await card.getByRole('button', { name: 'Resume unattended runs…' }).focus();
        await page.keyboard.press('Enter');
        const resumeDialog = page.getByRole('alertdialog', { name: 'Resume unattended runs?' });
        await expect(resumeDialog).toBeVisible();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Enter');
        await expect(resumeDialog).toBeHidden();
        await expect(card).toHaveAttribute('data-paused', 'false');
        await expect
          .poll(
            async () => {
              await page.getByRole('button', { name: 'Refresh' }).click();
              return taskRow.getByTestId('run-state-badge').textContent();
            },
            { message: 'the run of the task ran after the resume', timeout: 60_000 }
          )
          .toContain('Done');
        expect((await stub.requests(marker)).length).toBeGreaterThan(0);
      } finally {
        await user.delete(`/api/scheduled-tasks/${task.id}?deleteChats=1`);
      }
    }
  );

  test(
    'the page passes axe in dark mode with a row, the details, the stop question and the pause',
    { tag: '@gate' },
    async ({ page }) => {
      const { chatId, turn } = await startHungAnswer();
      await openRunsPage(page, { theme: 'dark', search: `?user=${USER.id}` });
      const card = page.getByTestId('unattended-pause-card');
      await expect(card).toHaveAttribute('data-paused', 'false');
      const row = chatRow(page, chatId);
      await expect(row).toHaveCount(1);
      await expect(row.getByTestId('run-state-badge')).toContainText('Running');
      expect(await blockingViolations(page), 'a running row in dark').toEqual([]);

      // The details drawer.
      await row.getByRole('button', { name: 'Show details' }).click();
      const drawer = page.getByRole('dialog', { name: 'Run details' });
      await expect(drawer.getByTestId('run-detail-picked-up-by')).toContainText('Server process');
      expect(await blockingViolations(page), 'the details in dark').toEqual([]);

      // The stop question, opened from the drawer, and the drawer after the stop.
      await drawer.getByRole('button', { name: 'Stop run…' }).click();
      const dialog = page.getByRole('alertdialog', { name: `Stop this run of ${USER.id}?` });
      await expect(dialog).toBeVisible();
      expect(await blockingViolations(page), 'the stop question in dark').toEqual([]);
      await dialog.getByRole('button', { name: 'Stop run' }).click();
      await expect(dialog).toBeHidden();
      await expect(drawer.getByRole('heading', { name: 'Overview' })).toBeFocused();
      expect(await endedWithin(turn), 'the hung answer ended after the stop').toBeTruthy();
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      await expect
        .poll(
          async () => {
            await page.getByRole('button', { name: 'Refresh' }).click();
            return row.getByTestId('run-state-badge').textContent();
          },
          { timeout: 20_000 }
        )
        .toContain('Stopped');
      await expect(page.getByTestId('runs-notice')).toBeVisible();
      expect(await blockingViolations(page), 'a stopped row and the notice in dark').toEqual([]);

      // The paused card (a warning callout) and the pause question.
      await card.getByRole('spinbutton', { name: 'Drain time (minutes)' }).fill('0');
      await card.getByRole('button', { name: 'Pause unattended runs…' }).click();
      const pauseDialog = page.getByRole('alertdialog', { name: 'Pause unattended runs?' });
      await expect(pauseDialog).toBeVisible();
      expect(await blockingViolations(page), 'the pause question in dark').toEqual([]);
      await pauseDialog.getByRole('button', { name: 'Pause unattended runs' }).click();
      await expect(pauseDialog).toBeHidden();
      await expect(card).toHaveAttribute('data-paused', 'true');
      await expect(card.getByTestId('unattended-pause-status')).toContainText('Paused since');
      expect(await blockingViolations(page), 'the paused card in dark').toEqual([]);
    }
  );
});
