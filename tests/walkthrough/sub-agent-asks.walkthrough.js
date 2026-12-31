// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A sub-agent asks the person in the chat it works for (#3196): the answer
 * hands a task to a sub-agent, the sub-agent asks a question, and its card
 * shows under the answer with its task, the app and "Acts as". A chip beside
 * the message box says a question waits. Once answered, only that sub-agent
 * goes on: it reports and the answer ends. The card says what the sub-agent
 * may do and how long it waits (#4671); a second question is left alone until
 * its time is over, and its card says so.
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:delegate-ask` makes the answer call `delegate`, and the task it
 * hands over names the sub-agent's own script, which asks with `ask_user`
 * (`tests/config/e2e-scripts.mjs`).
 *
 * The journey switches the preview feature on and lets the shipped Chat app ask
 * questions; the cleanup takes both back and deletes the chat, so every look
 * starts from a fresh install's state.
 */

const APP_ID = 'chat';
const ANSWER = { en: '2024', de: '2024' };

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

defineWalkthrough({
  name: 'sub-agent-asks',
  title: 'Sub-agents: a question from a sub-agent in the chat',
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

    // 1 · The answer hands a task to a sub-agent, which asks a question.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.step(1, 'The answer hands a task to a sub-agent, and the sub-agent asks you');
    await d.type(input, 'e2e-script:delegate-ask');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    const card = visible(page.getByTestId('subagent-interaction-card'));
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText('Which year should I look at?');
    const chip = visible(page.getByTestId('subagent-waiting-chip'));
    await expect(chip).toBeVisible();
    await expect(card.getByTestId('subagent-time-left')).toBeVisible();
    await expect(card.getByTestId('subagent-reads-only')).toBeVisible();
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-question-card',
      title: 'A sub-agent asks a question',
      description:
        'Under the answer, a card says a sub-agent asks a question. It names the task the answer gave the sub-agent, the app, that it acts with your rights and that it only reads. A line says how many minutes the sub-agent still waits. The question is in a box labelled as written by the sub-agent; below are the answer field, Send answer and Skip. The chip beside the message box says one question waits.'
    });

    // 2 · You answer on the card.
    await d.step(2, 'Answer on the card');
    await d.type(card.getByLabel(t('chat.subAgent.answer')), ANSWER[look.language]);
    await d.pause(800);
    await d.shot({
      slug: '02-answer',
      title: 'The answer on the card',
      description: `The answer "${ANSWER[look.language]}" is typed into the card's field, ready to send.`
    });
    await d.click(card.getByRole('button', { name: t('chat.subAgent.send') }));

    // 3 · The sub-agent goes on, reports, and the answer ends.
    const done = visible(page.getByText('E2E script delegate-ask: done'));
    await expect(done).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByTestId('subagent-interaction-card').filter({ visible: true })
    ).toHaveCount(0);
    await d.step(3, 'The sub-agent goes on and reports; the answer ends');
    await d.point(done);
    await d.pause();
    await d.shot({
      slug: '03-done',
      title: 'The answer goes on',
      description:
        'The card and the chip are gone. The sub-agent used the answer, wrote its report, and the answer ended with the text of the model stub.'
    });

    // 4 · A question nobody answers: the card stays and says its time is over.
    // The stub delegates in the first turn of a chat only: a new chat.
    await page.goto(`/apps/${APP_ID}`);
    await expect(
      page.getByText('E2E script delegate-ask: done').filter({ visible: true })
    ).toHaveCount(0);
    await expect(input).toBeEditable();
    await d.step(4, 'A question you do not answer in time');
    await d.type(input, 'e2e-script:delegate-ask');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    const late = visible(page.getByTestId('subagent-interaction-card'));
    await expect(late).toBeVisible({ timeout: 30_000 });
    // The 15 minutes pass on the page's clock; the server still waits and is stopped below.
    await page.clock.install();
    await page.clock.fastForward('16:00');
    await expect(late).toHaveAttribute('data-state', 'expired', { timeout: 30_000 });
    await expect(late.getByTestId('subagent-interaction-expired')).toBeVisible();
    await expect(late.getByRole('button', { name: t('chat.subAgent.send') })).toHaveCount(0);
    await late.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(late);
    await d.pause();
    await d.shot({
      slug: '04-not-answered-in-time',
      title: 'A question that was not answered in time',
      description:
        'The card of the second question stays under the answer. It has no answer field and no buttons any more, and says: Not answered in time. The sub-agent went on without your answer.'
    });
    const stop = visible(page.getByRole('button', { name: t('common.cancel'), exact: true }));
    if (await stop.count()) await stop.click();
  }
});
