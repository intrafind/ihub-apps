// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An answer with many sub-agents (#4672): the answer hands seven tasks out in
 * one step. The headline says what they came to, how long they took together
 * and what they used. The row that failed comes first, the done rows fold
 * behind "Show 5 done", and the task that started no sub-agent says why.
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:delegate-seven` makes the answer call `delegate` seven times
 * (`tests/config/e2e-scripts.mjs`).
 *
 * The journey switches the preview feature and parallel tool calls on and
 * sets the app to the level Extensive, which allows more than three
 * sub-agents per answer; the cleanup takes all of it back and deletes the chat.
 */

const APP_ID = 'chat';

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

async function setLevel(request, level) {
  const read = await request.get(`/api/admin/apps/${APP_ID}`);
  if (read.status() === 401) return false;
  if (!read.ok()) throw new Error(`Reading the app failed: HTTP ${read.status()}`);
  const app = await read.json();
  if (app.delegation === level) return true;
  app.delegation = level;
  const saved = await request.put(`/api/admin/apps/${APP_ID}`, { data: app });
  if (!saved.ok()) throw new Error(`Saving the app failed: HTTP ${saved.status()}`);
  return true;
}

defineWalkthrough({
  name: 'sub-agents-many',
  title: 'Sub-agents: an answer with many of them',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (!(await setLevel(request, 'normal'))) return;
    const off = await request.put('/api/admin/features', {
      data: { subAgents: false, parallelToolCalls: false }
    });
    if (!off.ok()) throw new Error(`Switching the features off failed: HTTP ${off.status()}`);
    const chats = await request.get('/api/chats');
    if (!chats.ok()) throw new Error(`Listing the chats failed: HTTP ${chats.status()}`);
    for (const chat of (await chats.json()).items || []) {
      const deleted = await request.delete(`/api/chats/${chat.id}`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', {
      data: { subAgents: true, parallelToolCalls: true }
    });
    expect(on.ok()).toBe(true);
    expect(await setLevel(page.request, 'extensive')).toBe(true);

    // 1 · Seven tasks in one step; the list shows what needs a look.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.step(1, 'The answer hands seven tasks out at once');
    await d.type(input, 'e2e-script:delegate-seven');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    await expect(visible(page.getByText('E2E script delegate-seven: done'))).toBeVisible({
      timeout: 60_000
    });
    const headline = visible(
      page.getByRole('button', {
        name: new RegExp(t('chat.subAgent.count.total_other', { count: 7 }))
      })
    );
    await expect(headline).toBeVisible();
    if ((await headline.getAttribute('aria-expanded')) !== 'true') await d.click(headline);
    const group = visible(page.getByTestId('subagent-group'));
    const toggle = group.getByTestId('subagent-done-toggle');
    await expect(toggle).toHaveText(t('chat.subAgent.showDone_other', { count: 5 }));
    await expect(group.getByTestId('subagent-row')).toHaveCount(2);
    await expect(group.getByTestId('subagent-row').first()).toHaveAttribute('data-state', 'failed');
    await expect(group.getByTestId('subagent-total-tokens')).toBeVisible();
    await group.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-folded',
      title: 'Seven tasks, two rows to look at',
      description:
        'The line above the list says 7 sub-agents: 5 done, 1 failed, 1 not started. The list does not repeat that count; its first line says the tokens they used together. Below it, only the failed sub-agent and the task that started none have a row, each with its reason. A line offers to show the 5 done ones.'
    });

    // 2 · The done rows open on demand.
    await d.step(2, 'Show the done ones');
    await d.click(toggle);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(group.getByTestId('subagent-row')).toHaveCount(7);
    await toggle.evaluate(el => el.scrollIntoView({ block: 'end' }));
    await d.pause();
    await d.shot({
      slug: '02-all-rows',
      title: 'All seven rows',
      description:
        'The five done sub-agents follow the two rows from before. Each names its task, how long it worked, its tokens and its report. The line below now offers to hide them again.'
    });
  }
});
