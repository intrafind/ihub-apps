// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  chatTurn,
  counter,
  openApp,
  restartServer,
  sendMessage,
  serverStatus,
  signInPage,
  signedIn,
  stub
} from './helpers.mjs';
import { APPROVAL_APP, MODELS, OTHER, TOOLS_APP, USER } from '../config/agents-scenario.mjs';

/**
 * What waits and what runs on the Notifications page (`/notifications`, #3782) in a real browser against the real server:
 *
 * - a hung answer of e2e-user is a row under 'Running' on a cold load of the page, e2e-other's
 *   list never holds it, and e2e-user stops it from the page by keyboard;
 * - a tool call that waits for e2e-user's approval is a row under 'Waiting for you' that says why and
 *   what to do, and its link opens the chat with the approval card back on screen (the page
 *   answers nothing itself);
 * - the page passes axe with a row in light and dark, and fits 320 px in German;
 * - (`@slow`) a run that ended needing a choice (a write in flight when the server was stopped the
 *   hard way) is a row under 'Waiting for you' with its reason and action, and 'Open to choose' lands
 *   on its card in the chat. Not seeded through `POST /__seed-job`: what the row and the card say
 *   is read from the run's summary and journal, which a job record does not hold (see
 *   `needs-attention.spec.js`), so the state is made the way it happens, by a `kill -9`.
 *
 * A chat answer is a stored run with a job only with `platform.runs.chatJobs` on: the spec starts
 * the server once with it on, and once more with the settings it found when it is done.
 */

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

/** Critical and serious axe violations of the page as it is now, as `rule: nodes` lines. */
async function blockingViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return results.violations
    .filter(v => v.impact === 'critical' || v.impact === 'serious')
    .map(v => `${v.id}: ${v.nodes.map(n => n.html).join(' | ')}`);
}

/** The rows of `GET /api/runs` of a signed-in API context. */
async function myRows(api, query = '') {
  const res = await api.get(`/api/runs${query}`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).items;
}

/**
 * Starts an answer of e2e-user that hangs at the model stub until released, waits until it reached
 * the stub, and returns its row of e2e-user's list.
 *
 * @returns {Promise<{chatId: string, runId: string, turn: Promise<unknown>}>}
 */
async function startHungAnswer() {
  const user = await signedIn(USER);
  const key = `activity-${crypto.randomUUID().slice(0, 8)}`;
  const chatId = `e2e-${crypto.randomUUID()}`;
  const turn = chatTurn(user, 'chat', `e2e-hang:${key}`, { chatId, modelId: MODELS.default });
  await expect
    .poll(async () => (await stub.stats()).hanging, {
      message: `the hang ${key} reaches the model stub`,
      timeout: 20_000
    })
    .toContain(key);
  let row;
  await expect
    .poll(
      async () => {
        row = (await myRows(user)).find(item => item.chatId === chatId);
        return row?.section;
      },
      { message: 'the hung answer is a row of e2e-user’s list', timeout: 20_000 }
    )
    .toBe('running');
  return { chatId, runId: row.runId, turn };
}

/** Waits at most 20 s for `turn` to end; null when it did not. */
function endedWithin(turn) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(null), 20_000);
  });
  return Promise.race([turn, timeout]).finally(() => clearTimeout(timer));
}

/** Open `/notifications` as a cold load (no navigation inside the app before). */
async function openNotifications(page, { theme = 'light', language = 'en' } = {}) {
  await page.addInitScript(stored => {
    window.localStorage.setItem('ih-dark-mode', stored);
  }, theme);
  await signInPage(page, USER);
  await page.goto(`/notifications?language=${language}`);
  const title = language === 'de' ? 'Benachrichtigungen' : 'Notifications';
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

test.describe('What waits and runs on the Notifications page', () => {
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
  });

  test(
    'a hung answer is a row under Running, nobody else sees it, and its owner stops it by keyboard',
    { tag: '@gate' },
    async ({ page }) => {
      const { runId, turn } = await startHungAnswer();

      // Another person's list never holds it, whatever they ask for.
      const other = await signedIn(OTHER);
      for (const query of ['', '?limit=200', `?runId=${runId}`, `?ownerId=${USER.id}`]) {
        expect((await myRows(other, query)).map(item => item.runId)).not.toContain(runId);
      }

      await openNotifications(page);
      const running = page.getByTestId('activity-running');
      await expect(running.getByRole('heading', { level: 2, name: /Running/ })).toBeVisible();
      const row = running.locator(`[data-testid="activity-row"][data-run-id="${runId}"]`);
      await expect(row).toHaveCount(1);
      await expect(row.getByTestId('run-state-badge')).toContainText('Running');
      expect(await blockingViolations(page)).toEqual([]);

      // Stop by keyboard: the run started no other run, so nothing asks first.
      const stop = row.getByRole('button', { name: 'Stop' });
      await stop.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(row).toHaveCount(0, { timeout: 25_000 });
      expect(await endedWithin(turn), 'the stopped answer ends').not.toBeNull();
    }
  );

  test(
    'a call that waits for approval is a row under Waiting for you that links to the run in its chat',
    { tag: '@gate' },
    async ({ page }) => {
      await signInPage(page, USER);
      const key = `activity-approve-${crypto.randomUUID().slice(0, 8)}`;
      await openApp(page, APPROVAL_APP);
      await sendMessage(
        page,
        `e2e-tool:e2e_counter_write:{"key":"${key}","value":"from the notifications page"}`
      );
      const card = page.getByTestId('tool-approval-card').filter({ visible: true });
      await expect(card.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
      const chatPath = new URL(page.url()).pathname;
      const chatId = chatPath.split('/').pop();

      await page.goto('/notifications?language=en');
      const needsYou = page.getByTestId('activity-needs-you');
      const row = needsYou
        .getByTestId('activity-row')
        .filter({ has: page.locator(`a[href*="${chatId}"]`) });
      await expect(row).toHaveCount(1);
      await expect(row.getByTestId('activity-row-reason')).toContainText('Waits for your approval');
      await expect(row.getByTestId('activity-row-expected')).toContainText('approve or decline');
      // The page answers nothing itself: no approve or decline button on the row.
      await expect(row.getByRole('button', { name: /Approve|Decline/ })).toHaveCount(0);
      await expect(needsYou.getByTestId('activity-needs-you-count')).not.toHaveText('0');
      expect(await blockingViolations(page)).toEqual([]);

      // The link goes to the run in its chat, and the card the row talks about is there again:
      // the turn stored no answer, so the chat puts it back from the run's pending approval.
      const runId = await row.getAttribute('data-run-id');
      await row.getByTestId('activity-row-open').click();
      await expect(page).toHaveURL(new RegExp(`${chatPath}#run-${runId}$`));
      await expect(page.getByRole('log', { name: 'Chat messages' })).toContainText(key);
      const reopened = page.getByTestId('tool-approval-card').filter({ visible: true });
      await expect(reopened.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();

      // The run still waits: stop it as its owner, so nothing is left behind.
      const stopped = await page.request.post(`/api/runs/${runId}/human-events`, {
        data: { kind: 'stop' }
      });
      expect(stopped.ok(), await stopped.text()).toBeTruthy();
    }
  );

  test('passes axe in dark mode and fits 320 px in German', { tag: '@gate' }, async ({ page }) => {
    const { runId, turn } = await startHungAnswer();

    await page.setViewportSize({ width: 320, height: 640 });
    await openNotifications(page, { theme: 'dark', language: 'de' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const row = page.locator(`[data-testid="activity-row"][data-run-id="${runId}"]`);
    await expect(row).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 2, name: /Läuft/ })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Stoppen' })).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, 'no horizontal scroll at 320 px').toBeLessThanOrEqual(0);
    expect(await blockingViolations(page)).toEqual([]);

    // Released, the answer ends: nothing is left running.
    await stub.releaseAll();
    expect(await endedWithin(turn), 'the released answer ends').not.toBeNull();
  });
  // @slow: the server is stopped the hard way while a write is in flight. Last in the file: it
  // restarts the server.
  test(
    'a run that needs a choice is a row under Waiting for you that opens its card in the chat',
    { tag: '@slow' },
    async ({ page }) => {
      await signInPage(page, USER);
      await openApp(page, TOOLS_APP);
      const key = `activity-unknown-${crypto.randomUUID().slice(0, 8)}`;
      await counter.holdWrites();
      try {
        await sendMessage(page, `e2e-tool:e2e_counter_write:{"key":"${key}"}`);
        await expect.poll(() => counter.waitingWrites(), { timeout: 30_000 }).toContain(key);
        await expect(page).toHaveURL(/\/c\/[^/]+$/);
        const chatPath = new URL(page.url()).pathname;
        const chatId = chatPath.split('/').pop();
        // The write took effect; nothing in iHub knows. The next start ends the run as needing
        // its owner's choice.
        await restartServer({ signal: 'SIGKILL' });

        await page.goto('/notifications?language=en');
        const needsYou = page.getByTestId('activity-needs-you');
        const row = needsYou
          .getByTestId('activity-row')
          .filter({ has: page.locator(`a[href*="${chatId}"]`) });
        await expect(row).toHaveCount(1, { timeout: 30_000 });
        await expect(row.getByTestId('activity-row-reason')).toContainText(
          'Whether it took effect is not known'
        );
        await expect(row.getByTestId('activity-row-expected')).toContainText(
          'Run it again only if it did not.'
        );
        const open = row.getByTestId('activity-row-open');
        await expect(open).toHaveText('Open to choose');
        expect(await blockingViolations(page)).toEqual([]);

        await open.click();
        await expect(page).toHaveURL(new RegExp(`${chatPath}#run-`));
        const card = page.getByTestId('needs-attention-card').filter({ visible: true });
        await expect(card).toBeVisible({ timeout: 30_000 });
        await expect(card.getByTestId('needs-attention-leaveAsIs')).toBeVisible();

        // Chosen in the card: the run needs nobody any more, and leaves the list.
        await card.getByTestId('needs-attention-leaveAsIs').click();
        const user = await signedIn(USER);
        await expect
          .poll(async () => (await myRows(user)).some(item => item.chatId === chatId), {
            message: 'the run left the list once its choice was made',
            timeout: 20_000
          })
          .toBe(false);
        expect(await counter.count(key)).toBe(1);
      } finally {
        await counter.reset();
      }
    }
  );
});
