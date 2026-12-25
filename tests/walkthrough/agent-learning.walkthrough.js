// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An agent learns from its runs: on its Lessons tab the owner turns learning
 * on, lets the agent look through its finished runs, checks the lesson it
 * proposes against those runs, and approves it, after editing the text. The approved rule goes into the agent's
 * instructions as a new version.
 *
 * The agent and three finished chats are created through the API; the runs and
 * the learning pass answer with the stub model of the end-to-end stack. The
 * journey switches the features `agents` and `agentLearning` on; the cleanup
 * deletes the agent with its chats and lessons and restores the features.
 */

const TEXTS = {
  en: {
    agent: 'Monthly report',
    goal: 'Write the monthly sales report.',
    tasks: ['Write the sales report.', 'Make the report again.', 'I need the report.'],
    edited: 'Ask which month the person means before you write the report.'
  },
  de: {
    agent: 'Monatsbericht',
    goal: 'Schreibe den monatlichen Vertriebsbericht.',
    tasks: [
      'Schreibe den Vertriebsbericht.',
      'Mach den Bericht noch einmal.',
      'Ich brauche den Bericht.'
    ],
    edited: 'Frage, welchen Monat die Person meint, bevor du den Bericht schreibst.'
  }
};

const FEATURES = ['agents', 'agentLearning'];

let agentId = null;
let featuresBefore = {};

defineWalkthrough({
  name: 'agent-learning',
  title: 'Let an agent learn from its runs',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    if (agentId) {
      const removed = await request.delete(`/api/agents/${agentId}`);
      if (removed.status() === 401) return;
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
      agentId = null;
    }
    const restore = Object.fromEntries(
      FEATURES.filter(id => featuresBefore[id] !== true).map(id => [id, false])
    );
    if (Object.keys(restore).length > 0) {
      const restored = await request.put('/api/admin/features', { data: restore });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the features failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language] || TEXTS.en;
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    const items = (await features.json()).items || [];
    featuresBefore = Object.fromEntries(
      FEATURES.map(id => [id, items.find(feature => feature.id === id)?.enabled === true])
    );
    const switched = await page.request.put('/api/admin/features', {
      data: Object.fromEntries(FEATURES.map(id => [id, true]))
    });
    expect(switched.ok()).toBe(true);

    const created = await page.request.post('/api/agents', {
      data: { name: text.agent, goal: text.goal }
    });
    expect(created.status()).toBe(201);
    agentId = (await created.json()).id;

    // Three finished runs for the agent to learn from.
    for (const task of text.tasks) {
      const chat = await page.request.post(`/api/agents/${agentId}/chats`, { data: {} });
      expect(chat.status()).toBe(201);
      const { chatId } = await chat.json();
      const sent = await page.request.post(`/api/chats/${chatId}/messages`, {
        data: { appId: agentId, message: { role: 'user', content: task } }
      });
      expect(sent.status(), await sent.text()).toBeLessThan(300);
    }
    await expect
      .poll(
        async () => {
          const chats = await page.request.get(`/api/agents/${agentId}/chats`);
          const list = (await chats.json()).items || [];
          return list.filter(entry => entry.endState).length;
        },
        { timeout: 30_000 }
      )
      .toBe(text.tasks.length);

    // 1 · The Lessons tab: learning is off until the owner turns it on.
    await page.goto(`/agents/${agentId}?tab=lessons`);
    const toggle = page.getByRole('checkbox', { name: t('agents.lessons.enabled') });
    await expect(toggle).not.toBeChecked();
    await d.step(1, 'Turn learning on');
    await d.click(toggle);
    await expect(toggle).toBeChecked();
    const collect = page.getByRole('button', { name: t('agents.lessons.collect') });
    await expect(collect).toBeEnabled();
    await expect(
      page.getByRole('button', { name: t('agents.lessons.saveSettings') })
    ).toBeEnabled();
    // The settings at the top of the screen, also on a phone.
    await page
      .getByRole('heading', { name: t('agents.lessons.title') })
      .evaluate(heading => heading.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-learning-on',
      title: 'Learning is on',
      description:
        'The Lessons tab of the agent. Learning is on: once a day the agent reads its finished runs and proposes what it saw in at least 3 runs within 30 days.'
    });

    // 2 · Look through the runs now: one lesson to review.
    await d.step(2, 'Look for lessons now');
    await d.click(collect);
    const approve = page.getByRole('button', { name: t('agents.lessons.approve') });
    await expect(approve).toBeVisible({ timeout: 30_000 });
    await approve.scrollIntoViewIfNeeded();
    await d.point(approve);
    await d.pause();
    await d.shot({
      slug: '02-proposal',
      title: 'A lesson to review',
      description:
        'The agent proposes a rule for its instructions, says why, and links the runs it saw it in. Nothing changes until the owner approves.'
    });

    // 3 · The new proposal is checked at once: its runs are answered again with
    // and without it. The panel shows the result when the check is done; the
    // owner can check again, for example after changing the agent.
    await d.step(3, 'Check the lesson against earlier runs');
    const verdict = page.getByTestId('lesson-check-verdict');
    const better = t('agents.lessons.check.verdict.better', { better: 3, total: 3 });
    await expect(verdict).toHaveText(better, { timeout: 60_000 });
    const again = page
      .getByTestId('lesson-check')
      .getByRole('button', { name: t('agents.lessons.check.again') });
    const checked = page.waitForResponse(
      response =>
        response.request().method() === 'POST' && /\/lessons\/[^/]+\/_check$/.test(response.url()),
      { timeout: 60_000 }
    );
    await d.click(again);
    expect((await checked).ok(), 'the second check succeeds').toBe(true);
    await expect(again).toBeEnabled({ timeout: 30_000 });
    await expect(verdict).toHaveText(better);
    await page.getByTestId('lesson-check').evaluate(box => box.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-checked',
      title: 'The lesson is checked',
      description:
        'The new proposal was checked at once: the agent answered the three runs again, with and without the lesson, without tools. The lesson made every answer better, with a reason for each run.'
    });

    // 4 · Edit the text and approve: the rule goes into the instructions.
    await d.step(4, 'Edit and approve the lesson');
    await d.click(page.getByRole('button', { name: t('agents.lessons.edit') }));
    const box = page.getByLabel(t('agents.lessons.editLabel'));
    await box.fill('');
    await d.type(box, text.edited);
    await d.click(approve);
    const decided = page.getByText(t('agents.lessons.decided_one', { count: 1 }));
    await expect(decided).toBeVisible();
    await d.click(decided);
    await expect(page.getByText(text.edited)).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-approved',
      title: 'The lesson is approved',
      description:
        "The approved lesson is listed as decided. Its text was added to the agent's instructions as a new version, which the version history can undo."
    });

    const agent = await page.request.get(`/api/agents/${agentId}`);
    expect((await agent.json()).instructions).toContain(text.edited);
  }
});
