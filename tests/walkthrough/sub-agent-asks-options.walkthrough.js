// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A sub-agent asks a question with many options (#4672): from eight options
 * on, the card offers a list to search in place of one radio button each.
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:delegate-ask-options` makes the answer call `delegate`, and the
 * task names the sub-agent's own script, which asks with `ask_user` and twelve
 * options (`tests/config/e2e-scripts.mjs`).
 *
 * The journey switches the preview feature on and lets the shipped Chat app ask
 * questions; the cleanup takes both back and deletes the chat.
 */

const APP_ID = 'chat';

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

defineWalkthrough({
  name: 'sub-agent-asks-options',
  title: 'Sub-agents: a question with many options',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', { data: { subAgents: false } });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
    if (!off.ok()) throw new Error(`Switching the feature off failed: HTTP ${off.status()}`);
    const read = await request.get(`/api/admin/apps/${APP_ID}`);
    if (!read.ok()) throw new Error(`Reading the app failed: HTTP ${read.status()}`);
    const app = await read.json();
    if (app.integrations?.ihub) {
      const { ihub: _ihub, ...rest } = app.integrations;
      app.integrations = rest;
      if (Object.keys(rest).length === 0) delete app.integrations;
      const saved = await request.put(`/api/admin/apps/${APP_ID}`, { data: app });
      if (!saved.ok()) throw new Error(`Resetting the app failed: HTTP ${saved.status()}`);
    }
    const chats = await request.get('/api/chats');
    if (!chats.ok()) throw new Error(`Listing the chats failed: HTTP ${chats.status()}`);
    for (const chat of (await chats.json()).items || []) {
      const deleted = await request.delete(`/api/chats/${chat.id}`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    // The preview feature on, and the Chat app may ask questions.
    const on = await page.request.put('/api/admin/features', { data: { subAgents: true } });
    expect(on.ok()).toBe(true);
    const app = await (await page.request.get(`/api/admin/apps/${APP_ID}`)).json();
    const saved = await page.request.put(`/api/admin/apps/${APP_ID}`, {
      data: {
        ...app,
        integrations: { ...(app.integrations || {}), ihub: { actions: ['ask_user'] } }
      }
    });
    expect(saved.ok()).toBe(true);

    // 1 · The sub-agent asks, and the card offers the options as a list to search.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.step(1, 'A sub-agent asks a question with twelve options');
    await d.type(input, 'e2e-script:delegate-ask-options');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    const card = visible(page.getByTestId('subagent-interaction-card'));
    await expect(card).toBeVisible({ timeout: 30_000 });
    const picker = card.getByTestId('subagent-question-picker');
    await expect(picker).toBeVisible();
    await expect(card.getByRole('radio')).toHaveCount(0);
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(picker.getByRole('combobox'));
    await d.pause();
    await d.shot({
      slug: '01-list',
      title: 'Many options as a list to search',
      description:
        'The card of the question "Which country?" shows a search field over a list of countries of one fixed height, in place of twelve radio buttons. Send answer is below.'
    });

    // 2 · Search narrows the list; one option is picked.
    await d.step(2, 'Search and pick');
    const search = picker.getByRole('combobox');
    await d.type(search, 'land');
    await expect(picker.getByRole('option')).toHaveCount(3);
    await d.click(picker.getByRole('option', { name: 'Poland' }));
    await d.pause(800);
    await d.shot({
      slug: '02-picked',
      title: 'The search narrows the list',
      description:
        'With "land" typed, the list shows Finland, Netherlands and Poland only. Poland is marked as picked.'
    });

    // 3 · The answer is sent and the sub-agent goes on.
    await d.step(3, 'Send the answer');
    await d.click(card.getByRole('button', { name: t('chat.subAgent.send') }));
    const done = visible(page.getByText('E2E script delegate-ask-options: done'));
    await expect(done).toBeVisible({ timeout: 30_000 });
    await d.point(done);
    await d.pause();
  }
});
