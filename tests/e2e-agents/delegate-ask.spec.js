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
  transcript
} from './helpers.mjs';
import { TOOLS_APP, USER } from '../config/agents-scenario.mjs';

/**
 * A sub-agent asks the person in the parent chat (#3196), in a real browser
 * against the real server: the answer hands a task to a sub-agent (script
 * `delegate-ask`), the sub-agent asks a question (`delegate-ask-child`), the
 * card shows under the answer with the sub-agent's task and "Acts as", a chip
 * beside the message box says a question waits, and once the person answers
 * on the card, only that sub-agent goes on: it reports, and the answer ends.
 *
 * Sub-agents are a preview feature that ships off: the spec starts the server
 * once with it on, and once more with the settings it found when it is done.
 */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

test.describe('A sub-agent that asks', () => {
  let seeded;

  test.beforeAll(async () => {
    seeded = (await serverStatus()).overlay || {};
    await restartServer({
      overlay: { ...seeded, features: { ...(seeded.features || {}), subAgents: true } }
    });
  });

  test.afterAll(async () => {
    await restartServer({ overlay: seeded });
  });

  test(
    'shows its question in the parent chat and goes on once it is answered',
    { tag: '@gate' },
    async ({ page }) => {
      await signInPage(page, USER);
      await openApp(page, TOOLS_APP);
      await sendMessage(page, 'e2e-script:delegate-ask');

      const card = page.getByTestId('subagent-interaction-card').filter({ visible: true });
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText('A sub-agent asks a question');
      await expect(card).toContainText('Which year should I look at?');
      await expect(card).toContainText('Find the open claims of the year the user names');
      await expect(card).toContainText('You, with your rights');
      await expect(
        page.getByTestId('subagent-waiting-chip').filter({ visible: true })
      ).toContainText('1 question waiting');

      const axe = await new AxeBuilder({ page })
        .include('[data-testid="subagent-interaction-stack"]')
        .withTags(WCAG_TAGS)
        .analyze();
      expect(axe.violations).toEqual([]);

      await card.getByLabel('Your answer').fill('2024');
      await card.getByRole('button', { name: 'Send answer' }).click();

      await expect(transcript(page).getByText('E2E script delegate-ask: done')).toBeVisible({
        timeout: 30_000
      });
      await expect(page.getByTestId('subagent-interaction-card')).toHaveCount(0);
      await expect(page.getByTestId('subagent-waiting-chip')).toHaveCount(0);
    }
  );
});
