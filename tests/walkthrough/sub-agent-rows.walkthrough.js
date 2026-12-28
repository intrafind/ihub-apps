// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The sub-agents of an answer in the chat (#3196): the answer hands two tasks
 * to two sub-agents, and its activity list says what they came to under one
 * headline ("2 sub-agents · 2 done"). Each sub-agent has a row with its task,
 * its state, how long it worked and the tokens it used; a row opens to show its steps, and its
 * report opens beside the chat. The ring next to the model gives the tokens of
 * the whole chat with its sub-agents apart, "About this answer" those of the
 * answer and each of its sub-agents.
 *
 * The model is the stub of the end-to-end stack: the message
 * `e2e-script:delegate-two` makes the answer call `delegate` twice, and each
 * task names the sub-agents' own script, which writes a report with one open
 * question (`tests/config/e2e-scripts.mjs`).
 *
 * The journey switches the preview feature on, and parallel tool calls so
 * both sub-agents work at once; the cleanup takes both back and deletes the
 * chat, so every look starts from a fresh install's state.
 */

const APP_ID = 'chat';

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

defineWalkthrough({
  name: 'sub-agent-rows',
  title: 'Sub-agents: their rows and reports in the chat',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', {
      data: { subAgents: false, parallelToolCalls: false }
    });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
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

    // 1 · The answer hands two tasks to two sub-agents; the headline says what they came to.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.step(1, 'The answer hands two tasks to two sub-agents');
    await d.type(input, 'e2e-script:delegate-two');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    await expect(visible(page.getByText('E2E script delegate-two: done'))).toBeVisible({
      timeout: 30_000
    });
    const headline = visible(
      page.getByRole('button', {
        name: new RegExp(t('chat.subAgent.count.total_other', { count: 2 }))
      })
    );
    await expect(headline).toBeVisible();
    await d.point(headline);
    await d.pause();
    await d.shot({
      slug: '01-headline',
      title: 'What the sub-agents came to',
      description:
        'Above the answer, the activity line says "2 sub-agents · 2 done": the answer handed two tasks to two sub-agents, and both finished.'
    });

    // 2 · The rows: one per sub-agent, with its state, time, report and open questions.
    await d.step(2, 'One row per sub-agent');
    await d.click(headline);
    const group = visible(page.getByTestId('subagent-group'));
    await expect(group.getByTestId('subagent-row')).toHaveCount(2);
    await group.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '02-rows',
      title: 'A row per sub-agent',
      description:
        'The list shows both sub-agents under one headline. Each row names its task, shows the state Done, how long it worked and the tokens it used, links its report, and says that its report lists one open point.'
    });

    // 3 · The tokens of the chat: split in the ring's panel, one total under an answer.
    await d.step(3, 'What the chat used, sub-agents apart');
    await d.click(visible(page.getByTestId('context-usage-button')));
    const tokens = visible(page.getByTestId('context-usage-panel'));
    await expect(tokens.getByTestId('chat-tokens-subagents')).toContainText(
      t('chat.tokens.subAgents_other', { count: 2 })
    );
    await tokens.getByTestId('chat-tokens').evaluate(el => el.scrollIntoView({ block: 'end' }));
    await d.pause();
    await d.shot({
      slug: '03-chat-tokens',
      title: 'The tokens of the chat',
      description:
        '"Used in this chat" lists the input and output tokens of the answers, of the two sub-agents and of the titles and checks, and the total.'
    });
    await page.keyboard.press('Escape');
    await d.step(4, 'The total under an answer');
    // The answer rests on the reports of its sub-agents, and the chip says so.
    await expect(visible(page.getByTestId('answer-basis-chip'))).toContainText(
      t('chatMessage.answerBasis.kind.subagents')
    );
    await d.click(visible(page.getByTestId('answer-basis-chip')));
    const about = visible(page.getByTestId('answer-basis-tokens'));
    await expect(about).toContainText(t('chat.tokens.title'));
    await about.evaluate(el => el.scrollIntoView({ block: 'nearest' }));
    await d.pause();
    await d.shot({
      slug: '04-answer-tokens',
      title: 'What the answer is based on, and the total',
      description:
        'The chip under the answer names Sub-agents: the answer was written from their reports. "About this answer" says so in a sentence and shows on one line how many tokens the whole chat has used, its sub-agents included.'
    });
    await page.keyboard.press('Escape');

    // 5 · A row opens and shows the steps of its sub-agent.
    await d.step(5, 'Open a row to see what the sub-agent did');
    const first = group.getByTestId('subagent-row').first();
    const disclosure = first.locator('button[aria-expanded]');
    await d.click(disclosure);
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    await expect(first).not.toContainText(t('chat.subAgent.steps.loading'));
    await d.pause();
    await d.shot({
      slug: '05-steps',
      title: 'The steps of a sub-agent',
      description:
        'The first row is open. Below it, the steps of the sub-agent are listed; this one wrote its report without calling a tool, so the list says it used no tools.'
    });

    // 6 · The report opens beside the chat.
    await d.step(6, 'Open the report');
    await d.click(first.getByTestId('subagent-report'));
    const report = visible(page.getByText('The limit is 150 EUR a night.'));
    await expect(report).toBeVisible({ timeout: 15_000 });
    await d.point(report);
    await d.pause();
    await d.shot({
      slug: '06-report',
      title: 'The report of a sub-agent',
      description:
        'The report opens in the workspace pane beside the chat: the task, then Findings, Evidence, Open questions and Not done.'
    });

    // 7 · A sub-agent that ended early says why on its row.
    await d.step(7, 'Stop the answer while two sub-agents work');
    // In a chat of its own: the limits for sub-agents count per chat.
    await page.keyboard.press('Escape');
    await page.goto(`/apps/${APP_ID}`);
    const next = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(next).toBeEditable();
    await d.type(next, 'e2e-script:delegate-two-hold');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    const stop = visible(
      page.getByRole('button', { name: t('chat.subAgent.stopWith_other', { count: 2 }) })
    );
    await expect(stop).toBeVisible({ timeout: 30_000 });
    await d.click(stop);
    const stopped = visible(page.locator('[data-testid="subagent-row"][data-state="stopped"]'));
    const stoppedHeadline = page
      .getByRole('button', {
        name: new RegExp(t('chat.subAgent.count.total_other', { count: 2 }))
      })
      .filter({ visible: true })
      .last();
    await expect(stoppedHeadline).toBeVisible({ timeout: 30_000 });
    if ((await stoppedHeadline.getAttribute('aria-expanded')) !== 'true') {
      await d.click(stoppedHeadline);
    }
    await expect(stopped).toContainText(t('chat.subAgent.reason.stopped_with_answer'), {
      timeout: 30_000
    });
    await stopped.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '07-stopped',
      title: 'Why a sub-agent ended early',
      description:
        'The answer was stopped while two sub-agents worked. Each row shows Stopped and says why: it was stopped together with the answer.'
    });
  }
});
