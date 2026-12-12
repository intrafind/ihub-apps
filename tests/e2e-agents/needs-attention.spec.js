// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import {
  counter,
  openApp,
  restartServer,
  sendMessage,
  serverStatus,
  signInPage,
  transcript
} from './helpers.mjs';
import { TOOLS_APP, USER } from '../config/agents-scenario.mjs';

/**
 * A run that stopped during a write asks before anything is repeated
 * (docs/background-runs.md), in a real browser against the real server, with
 * chat turns as stored runs (`platform.runs.chatJobs` on):
 *
 * - The model stub calls the write tool `e2e_counter_write`; the counter takes
 *   the write and holds its answer (`counter.holdWrites()`), and the server is
 *   stopped the hard way (`restartServer({ signal: 'SIGKILL' })`) while the
 *   call is in flight. The write took effect; nothing in iHub knows.
 * - The next start picks the answer up, does not repeat the write (the counter
 *   stays at 1) and ends it as needs attention. Under the answer the card names
 *   the action, where it ran and when, says why nothing was repeated and what
 *   the person can do, in English and in German. "Leave as is" comes first and
 *   has the focus.
 * - "Run again…" asks first; confirmed, a new answer in the same chat runs the
 *   write once more.
 *
 * No kill point is used: the stop comes from outside, as an administrator's
 * `kill -9` would. The state is not seeded through `POST /__seed-job`: what the
 * card shows is read from the run's journal and the chat, which a job record
 * does not hold.
 *
 * Where it runs: the test restarts the server twice and is tagged `@slow`, so
 * it runs in the full suite (and nightly), never in the pull request gate, and
 * `agents-spec-map.json` maps no path to it (a row would select nothing in the
 * gate). What a pull request changes is covered there by the card's unit test
 * (`tests/unit/client/needs-attention-card.test.jsx`: texts in en and de, the
 * focus, the confirmation) and the fault test
 * (`server/tests/faults/unknown-outcome.fault.test.js`).
 */
test.describe('A write whose outcome is unknown', () => {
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
    await counter.reset();
    await restartServer({ overlay: seeded });
  });

  // @slow: two restarts of the server, one of them the hard way.
  test(
    'is not repeated after a hard stop; the card asks, and "Run again" runs it once more',
    { tag: '@slow' },
    async ({ page }) => {
      await signInPage(page, USER);
      await openApp(page, TOOLS_APP);
      const key = `unknown-${crypto.randomUUID().slice(0, 8)}`;
      await counter.holdWrites();
      await sendMessage(page, `e2e-tool:e2e_counter_write:{"key":"${key}"}`);
      // The write arrived and took effect; its answer waits.
      await expect.poll(() => counter.waitingWrites(), { timeout: 30_000 }).toContain(key);
      expect(await counter.count(key)).toBe(1);
      await expect(page).toHaveURL(/\/c\/[^/]+$/);
      const chatPath = new URL(page.url()).pathname;

      await restartServer({ signal: 'SIGKILL' });

      // English: the card under the answer, the focus on "Leave as is".
      await page.goto(`${chatPath}?language=en`);
      const card = page.getByTestId('needs-attention-card').filter({ visible: true });
      await expect(card).toBeVisible({ timeout: 30_000 });
      expect(await counter.count(key)).toBe(1);
      await expect(card.getByTestId('needs-attention-action')).toHaveText('Count a write');
      await expect(card.getByTestId('needs-attention-target')).toHaveText(/\S/);
      await expect(card.getByTestId('needs-attention-reason')).toContainText(
        'The server stopped while "Count a write" was in progress. Whether it took effect is not known, so it was not repeated.'
      );
      await expect(card.getByTestId('needs-attention-expected')).toContainText(
        'whether it took effect. Run it again only if it did not.'
      );
      await expect(card.getByRole('button')).toHaveText(['Leave as is', 'Run again…']);
      await expect(card.getByTestId('needs-attention-leaveAsIs')).toBeFocused();

      // German. The action keeps the name the run gave it (the turn ran in English).
      await page.goto(`${chatPath}?language=de`);
      const karte = page.getByTestId('needs-attention-card').filter({ visible: true });
      await expect(karte.getByTestId('needs-attention-reason')).toContainText(
        'Der Server wurde angehalten, während „Count a write“ ausgeführt wurde. Ob die Aktion wirksam wurde, ist nicht bekannt; sie wurde deshalb nicht wiederholt.'
      );
      await expect(karte.getByText('Aktion erforderlich')).toBeVisible();
      await expect(karte.getByTestId('needs-attention-expected')).toContainText(
        'Führen Sie sie nur erneut aus, wenn das nicht der Fall ist.'
      );
      await expect(karte.getByRole('button')).toHaveText(['So belassen', 'Erneut ausführen …']);

      // Run again: asked first, then one more write in a new answer of the chat.
      await counter.reset();
      await page.goto(`${chatPath}?language=en`);
      const again = page.getByTestId('needs-attention-card').filter({ visible: true });
      await again.getByTestId('needs-attention-runAgain').click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText('Run "Count a write" again?');
      await expect(dialog).toContainText('may have taken effect already');
      expect(await counter.count(key)).toBe(0);
      await dialog.getByRole('button', { name: 'Run again', exact: true }).click();
      await expect(again.getByTestId('needs-attention-started')).toBeVisible();
      await expect(transcript(page).getByText(/E2E tool result seen:/)).toBeVisible({
        timeout: 30_000
      });
      expect(await counter.count(key)).toBe(1);
      // The choice is made: the card offers nothing more.
      await expect(again.getByRole('button')).toHaveCount(0);
    }
  );
});
