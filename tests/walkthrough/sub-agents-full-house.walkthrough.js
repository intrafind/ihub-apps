// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The most an answer can hold at once (#4672): ten sub-agents, of which one
 * failed, one never started, three ask a question and five go on in the
 * background. The chat must stay readable: the rows that need the reader come
 * first, one question card shows at a time, and the line above the message
 * box counts the questions and the background work.
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:delegate-ten` makes the answer call `delegate` ten times in two
 * steps (`tests/config/e2e-scripts.mjs`). The background sub-agents hang at the
 * stub; the cleanup stops them.
 *
 * The journey switches the preview feature and parallel tool calls on, lets
 * the Chat app ask questions, sets it to the level Extensive and lets more
 * sub-agents work for one person at a time (the default is five); the cleanup
 * takes all of it back and deletes the chat.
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

async function setAsking(request, on) {
  const read = await request.get(`/api/admin/apps/${APP_ID}`);
  if (!read.ok()) throw new Error(`Reading the app failed: HTTP ${read.status()}`);
  const app = await read.json();
  const { ihub: _ihub, ...rest } = app.integrations || {};
  app.integrations = on ? { ...rest, ihub: { actions: ['ask_user'] } } : rest;
  if (Object.keys(app.integrations).length === 0) delete app.integrations;
  const saved = await request.put(`/api/admin/apps/${APP_ID}`, { data: app });
  if (!saved.ok()) throw new Error(`Saving the app failed: HTTP ${saved.status()}`);
}

/** How many sub-agents may work for one person at a time; null is the default (5). */
async function setWorkingAtOnce(request, count) {
  const saved = await request.patch('/api/admin/run-limits', {
    data: { subAgents: { maxConcurrentPerUser: count } }
  });
  if (!saved.ok()) throw new Error(`Saving the limit failed: HTTP ${saved.status()}`);
}

defineWalkthrough({
  name: 'sub-agents-full-house',
  title: 'Sub-agents: ten at once, with questions and background work',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (!(await setLevel(request, 'normal'))) return;
    await setAsking(request, false);
    await setWorkingAtOnce(request, null);
    const chats = await request.get('/api/chats');
    if (!chats.ok()) throw new Error(`Listing the chats failed: HTTP ${chats.status()}`);
    for (const chat of (await chats.json()).items || []) {
      // The background sub-agents hang at the stub: stopped, they no longer
      // count as working when the next look plays.
      const working = await request.get(`/api/chats/${chat.id}/delegates?limit=50`);
      for (const item of working.ok() ? (await working.json()).items || [] : []) {
        await request.post(`/api/chats/${chat.id}/delegates/${item.runId}/_cancel`);
      }
      const deleted = await request.delete(`/api/chats/${chat.id}`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
      }
    }
    const off = await request.put('/api/admin/features', {
      data: { subAgents: false, parallelToolCalls: false }
    });
    if (!off.ok()) throw new Error(`Switching the features off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', {
      data: { subAgents: true, parallelToolCalls: true }
    });
    expect(on.ok()).toBe(true);
    expect(await setLevel(page.request, 'extensive')).toBe(true);
    await setAsking(page.request, true);
    // Three that wait and five in the background work at the same time. Room
    // to spare: what the look before started may still count for a moment.
    await setWorkingAtOnce(page.request, 30);

    // 1 · Ten tasks in one step.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.step(1, 'The answer hands ten tasks out at once');
    await d.type(input, 'e2e-script:delegate-ten');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    const rows = page.getByTestId('subagent-row').filter({ visible: true });
    await expect(rows).toHaveCount(10, { timeout: 45_000 });
    const card = visible(page.getByTestId('subagent-interaction-card'));
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByTestId('subagent-interaction-card').filter({ visible: true })
    ).toHaveCount(1);
    // The rows that need the reader come first: the three that wait, and the failed one.
    await expect(rows.nth(0)).toHaveAttribute('data-state', /waiting|failed/);
    await expect(rows.nth(3)).toHaveAttribute('data-state', /waiting|failed/);
    const group = visible(page.getByTestId('subagent-group'));
    await group.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(group);
    await d.pause();
    await d.shot({
      slug: '01-ten-rows',
      title: 'Ten sub-agents in one answer',
      description:
        'The headline counts ten sub-agents: 3 wait for you, 1 failed, 5 work in the background, 1 did not start. The list has ten rows. The three that wait for an answer and the one that failed come first. Then follow the task that started no sub-agent, with its reason, and five that continue in the background.'
    });

    // 2 · One question at a time.
    await d.step(2, 'Three questions, one card at a time');
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const next = visible(page.getByRole('button', { name: t('chat.subAgent.next'), exact: true }));
    await expect(next).toBeVisible();
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '02-first-card',
      title: 'The first of three questions',
      description:
        'One card shows the question of one sub-agent, with its task. A line says it is question 1 of 3, with Previous and Next beside it.'
    });
    await d.click(next);
    await d.pause(600);
    await d.shot({
      slug: '03-second-card',
      title: 'The next question',
      description: 'After Next, the card shows question 2 of 3 with the task of another sub-agent.'
    });

    // 3 · The line above the message box counts what goes on.
    await d.step(3, 'The line above the message box');
    const strip = visible(page.getByTestId('background-sub-agent-strip'));
    await expect(strip).toBeVisible();
    await expect(visible(page.getByTestId('subagent-waiting-chip'))).toBeVisible();
    await expect(
      page.getByTestId('background-sub-agent-chip').filter({ visible: true }).first()
    ).toBeVisible();
    await d.point(strip);
    await d.pause();
    await d.shot({
      slug: '04-strip-open',
      title: 'What goes on, above the message box',
      description:
        'Above the message box, a chip says 3 questions wait. Below it, the sub-agents that work in the background show as chips, each with its task, how long it has worked and Stop; a line offers the ones that do not fit.'
    });
  }
});
