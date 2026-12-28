// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Sub-agents under Admin → Runs (#4663): the row of a run says how many
 * sub-agents it started, its details list them with state, start, end, reason
 * and tokens, and an administrator stops one that works on after the answer.
 * The stop asks first and is written to the audit log.
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:delegate-background-hold` makes the answer call `delegate` with
 * `background: true`, and its sub-agent waits at the model until it is stopped
 * (`tests/config/e2e-scripts.mjs`).
 *
 * `platform.runs.subAgents.background` is set in the end-to-end contents
 * (`tests/config/e2e-contents.mjs`); the journey switches the preview feature
 * on, and the cleanup takes it back and deletes the chat (and with it a
 * sub-agent that still runs), so every look starts from a fresh install's state.
 */

const APP_ID = 'chat';

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

defineWalkthrough({
  name: 'sub-agents-admin-runs',
  title: 'Admin → Runs: the sub-agents of a run, and stopping one',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', { data: { subAgents: false } });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
    if (!off.ok()) throw new Error(`Switching the feature off failed: HTTP ${off.status()}`);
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
    const on = await page.request.put('/api/admin/features', { data: { subAgents: true } });
    expect(on.ok()).toBe(true);

    // Before the journey: an answer lets a sub-agent work on after it ended.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await input.fill('e2e-script:delegate-background-hold');
    await visible(page.getByRole('button', { name: t('common.send'), exact: true })).click();
    await expect(visible(page.getByTestId('background-sub-agent-chip'))).toBeVisible({
      timeout: 30_000
    });

    // 1 · The list: the run says how many sub-agents it started.
    await d.step(1, 'The runs that started sub-agents');
    await page.goto('/admin/runs?withSubAgents=true');
    const count = page.getByTestId('run-sub-agent-count').first();
    await expect(count).toBeVisible({ timeout: 30_000 });
    await d.point(page.getByTestId('runs-filter-with-sub-agents'));
    await d.pause();
    await d.shot({
      slug: '01-runs-with-sub-agents',
      title: 'The runs that started sub-agents',
      description:
        'Admin → Runs with the filter "Only runs that started sub-agents". Under the state of a run, the row says how many sub-agents it started.'
    });

    // 2 · The details: every sub-agent with state, start, end, reason and tokens.
    await d.step(2, 'The sub-agents of one run');
    const row = page.getByRole('row').filter({ has: page.getByTestId('run-sub-agent-count') });
    await d.click(row.first().getByRole('button', { name: t('admin.runs.details.open') }));
    const drawer = page.getByTestId('run-detail-drawer');
    const subAgent = drawer.getByTestId('run-sub-agent').first();
    await expect(subAgent).toBeVisible();
    await expect(subAgent.getByTestId('run-sub-agent-state')).toHaveText(
      t('admin.runs.subAgents.states.running')
    );
    await subAgent.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(subAgent);
    await d.pause();
    await d.shot({
      slug: '02-sub-agent-details',
      title: 'The sub-agents of a run',
      description:
        'The details of the run list its sub-agents: state, start, end, the reason it ended, tokens and run ID. The task, the report and the steps are not shown. A sub-agent that works on after the answer has a Stop button.'
    });

    // 3 · The stop asks first and names the audit log.
    await d.step(3, 'Stop the sub-agent');
    await d.click(subAgent.getByTestId('run-sub-agent-stop'));
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-confirm-stop',
      title: 'The stop asks first',
      description:
        'The question names the person the sub-agent works for and says that the stop is recorded in the audit log.'
    });
    await d.click(dialog.getByRole('button', { name: t('admin.runs.stop.confirm'), exact: true }));
    await expect(page.getByTestId('runs-notice')).toBeVisible({ timeout: 15_000 });

    // 4 · The sub-agent is stopped, and its row says by whom.
    await d.step(4, 'The sub-agent is stopped');
    const reason = drawer.getByTestId('run-sub-agent-reason').first();
    // The sub-agent records its end a moment after the stop: read the list again until it has.
    await expect(async () => {
      await page.reload();
      await row
        .first()
        .getByRole('button', { name: t('admin.runs.details.open') })
        .click({ timeout: 5_000 });
      await expect(reason).toHaveText(t('admin.runs.subAgents.reasons.stopped_by_admin'), {
        timeout: 3_000
      });
    }).toPass({ timeout: 30_000 });
    await expect(drawer.getByTestId('run-sub-agent-stop')).toHaveCount(0);
    await d.point(reason);
    await d.pause();
    await d.shot({
      slug: '04-stopped',
      title: 'The sub-agent is stopped',
      description:
        'The sub-agent is "Stopped", with the reason "An administrator stopped it" and the time it ended. The Stop button is gone.'
    });
  }
});
