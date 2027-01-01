// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  openApp,
  restartServer,
  sendMessage,
  serverStatus,
  signInPage,
  stub,
  transcript
} from './helpers.mjs';
import { TOOLS_APP, USER } from '../config/agents-scenario.mjs';

/**
 * The sub-agents of an answer in the chat (#3196), in a real browser against
 * the real server:
 *
 * - two sub-agents started in one step (script `delegate-two`) show as two rows
 *   under one headline, each done, each with its report and its open question;
 *   the report opens in the workspace pane, and a row opened by keyboard loads
 *   its steps;
 * - while two sub-agents work (script `delegate-two-hold`), Stop names them,
 *   and stopping the answer stops both;
 * - a sub-agent whose model fails (script `delegate-fail`) shows as failed and
 *   says why, the other one reports, and the answer still ends;
 * - a sub-agent in the background (script `delegate-background`) shows as a
 *   chip while it works, and its report starts an answer by itself.
 *
 * Sub-agents are a preview feature that ships off, and calls run side by side
 * only with `parallelToolCalls` on: the spec starts the server once with both
 * on, and once more with the settings it found when it is done.
 */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

test.describe('The sub-agents of an answer', () => {
  let seeded;

  test.beforeAll(async () => {
    seeded = (await serverStatus()).overlay || {};
    await restartServer({
      // Sub-agents of one step work side by side when tool calls run in parallel.
      overlay: {
        ...seeded,
        features: { ...(seeded.features || {}), subAgents: true, parallelToolCalls: true }
      }
    });
  });

  test.afterAll(async () => {
    await stub.releaseAll();
    await restartServer({ overlay: seeded });
  });

  test(
    'show as rows under one headline, with their reports',
    { tag: '@gate' },
    async ({ page }) => {
      await signInPage(page, USER);
      await openApp(page, TOOLS_APP);
      await sendMessage(page, 'e2e-script:delegate-two');
      await expect(transcript(page).getByText('E2E script delegate-two: done')).toBeVisible({
        timeout: 30_000
      });

      // The answer rests on the reports: the chip says so, never "Model knowledge".
      const basis = transcript(page).getByTestId('answer-basis-chip').filter({ visible: true });
      await expect(basis.last()).toContainText('Sub-agents');
      await expect(basis.last()).not.toContainText('Model knowledge');

      // The activity list of a finished answer starts closed.
      // Its line carries the count and the states; the list below does not say
      // them a second time, only the time and tokens of all.
      const activity = transcript(page).getByRole('button', { name: /2 sub-agents/ });
      await expect(activity).toContainText('2 done');
      await activity.click();
      const group = page.getByTestId('subagent-group').filter({ visible: true });
      await expect(group).not.toContainText('2 sub-agents');
      await expect(group).toContainText('20 tokens');
      const rows = group.getByTestId('subagent-row');
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toHaveAttribute('data-state', 'done');
      await expect(rows.first()).toContainText('Report lists 1 open point');

      const axe = await new AxeBuilder({ page })
        .include('[data-testid="subagent-group"]')
        .withTags(WCAG_TAGS)
        .analyze();
      expect(axe.violations).toEqual([]);

      // A row opens by keyboard and loads its steps.
      const disclosure = rows.first().locator('button[aria-expanded]');
      await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
      await disclosure.focus();
      await page.keyboard.press('Enter');
      await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
      await expect(rows.first()).not.toContainText('Loading steps');

      // The report opens in the workspace pane.
      await rows
        .first()
        .getByRole('button', { name: /Open the report of/ })
        .click();
      await expect(page.getByText('The limit is 150 EUR a night.').first()).toBeVisible({
        timeout: 15_000
      });
    }
  );

  test('stop with the answer, and Stop says how many', { tag: '@gate' }, async ({ page }) => {
    await signInPage(page, USER);
    await openApp(page, TOOLS_APP);
    await sendMessage(page, 'e2e-script:delegate-two-hold');

    const stop = page.getByRole('button', { name: 'Stop answer and 2 sub-agents' });
    await expect(stop.filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
    await stop.filter({ visible: true }).first().click();

    // The answer ends; its activity list, closed now, says both stopped.
    const activity = transcript(page).getByRole('button', { name: /2 sub-agents/ });
    await expect(activity).toContainText('2 stopped', { timeout: 30_000 });
    await activity.click();
    const group = page.getByTestId('subagent-group').filter({ visible: true });
    await expect(group.getByTestId('subagent-row')).toHaveCount(2);
    // On the server too: neither sub-agent still waits for the model.
    await expect
      .poll(async () => (await stub.stats()).hanging.filter(key => key === 'delegate-two-hold'), {
        timeout: 15_000
      })
      .toEqual([]);
    await expect(group.locator('[data-testid="subagent-row"][data-state="stopped"]')).toHaveCount(
      2,
      { timeout: 30_000 }
    );
  });

  test('one fails and says why, the other reports', { tag: '@gate' }, async ({ page }) => {
    await signInPage(page, USER);
    await openApp(page, TOOLS_APP);
    await sendMessage(page, 'e2e-script:delegate-fail');
    await expect(transcript(page).getByText('E2E script delegate-fail: done')).toBeVisible({
      timeout: 30_000
    });

    const activity = transcript(page).getByRole('button', { name: /2 sub-agents/ });
    await expect(activity).toContainText('1 failed');
    // Open while the answer streams, closed once it is over: a click before that closes it.
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await activity.click();
    const group = page.getByTestId('subagent-group').filter({ visible: true });
    const failed = group.locator('[data-testid="subagent-row"][data-state="failed"]');
    await expect(failed).toHaveCount(1);
    await expect(failed.getByTestId('subagent-reason')).toHaveText(
      'Failed. Ask again, or with a smaller task.'
    );
    // What the model's provider said stays out of the row.
    await expect(failed).not.toContainText('refused this request');
    const done = group.locator('[data-testid="subagent-row"][data-state="done"]');
    await expect(done).toHaveCount(1);
    await expect(done.getByRole('button', { name: /Open the report of/ })).toBeVisible();
  });

  test(
    'one in the background reports back and starts an answer',
    { tag: '@gate' },
    async ({ page }) => {
      test.setTimeout(180_000);
      await signInPage(page, USER);
      await openApp(page, TOOLS_APP);
      await sendMessage(page, 'e2e-script:delegate-background');
      await expect(
        transcript(page).getByText('A sub-agent reads the supplier contracts in the background.')
      ).toBeVisible({ timeout: 30_000 });
      const chip = page.getByTestId('background-sub-agent-chip').filter({ visible: true });
      await expect(chip.first()).toBeVisible({ timeout: 15_000 });

      // The report wakes the chat: an answer starts without a message of the person.
      // The open chat shows it by itself, without a reload, and says so to a
      // screen reader: nothing the person did brought the answer.
      const said = [];
      await page.exposeFunction('noteAnnounced', text => said.push(text));
      await page.evaluate(() => {
        const region = document.querySelector('[data-testid="announcer"]');
        new MutationObserver(() => {
          if (region.textContent) window.noteAnnounced(region.textContent);
        }).observe(region, { childList: true, characterData: true, subtree: true });
      });
      const wakeLine = page.getByTestId('wake-line').filter({ visible: true }).first();
      await expect(wakeLine).toBeVisible({ timeout: 90_000 });
      await expect.poll(() => said.join(' | '), { timeout: 10_000 }).toMatch(/The chat continue/);
      await expect(
        transcript(page).getByText('The sub-agent is done: three supplier contracts end this year.')
      ).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('background-sub-agent-chip')).toHaveCount(0);
    }
  );
});
