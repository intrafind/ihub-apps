// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import { counter, openApp, sendMessage, signInPage, transcript } from './helpers.mjs';
import { APPROVAL_APP, USER } from '../config/agents-scenario.mjs';

/**
 * A call that waits for the person's approval goes on once they approve, in a
 * real browser against the real server: the app asks before every tool call,
 * the model stub makes one call of the write tool `e2e_counter_write`, the
 * person approves it on the card, the call runs once with the arguments the
 * card showed, and the answer continues from its result and ends.
 *
 * The continuation hands the agent loop the paused transcript and the approved
 * call in the loop's one resume shape (`server/services/loop/loopResume.js`),
 * and the loop writes the call to the run's journal before it runs it
 * (docs/run-ledger.md, the flush rule).
 */
test.describe('An approved call', () => {
  test(
    'runs once after the person approves it, and the answer goes on and ends',
    { tag: '@gate' },
    async ({ page }) => {
      await signInPage(page, USER);
      const key = `approve-${crypto.randomUUID().slice(0, 8)}`;
      await openApp(page, APPROVAL_APP);

      await sendMessage(
        page,
        `e2e-tool:e2e_counter_write:{"key":"${key}","value":"approved in the chat"}`
      );
      const card = page.getByTestId('tool-approval-card').filter({ visible: true });
      const approve = card.getByRole('button', { name: 'Approve', exact: true });
      await expect(approve).toBeVisible();
      // Nothing runs before the decision.
      expect(await counter.count(key)).toBe(0);

      await approve.click();
      // The answer continues from the call's result and ends.
      await expect(transcript(page).getByText(/E2E tool result seen:/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
      expect(await counter.count(key)).toBe(1);
      const { counters } = await counter.read();
      expect(counters[key].values).toEqual(['approved in the chat']);
    }
  );
});
