// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Work until done (feature `goalRuns`): in a chat with an agent the person
 * sends a goal with "Done when". The agent answers, a check finds the goal not
 * met yet and sends it on, the agent answers again and the next check finds
 * it met. The answer lists both checks. The stand-in model answers the checks
 * (`tests/config/e2e-llm-stub.mjs`, `goalVerdictFor`). The journey switches
 * `agents` and `goalRuns` on and creates an agent; the cleanup undoes both.
 */

const TEXTS = {
  en: {
    name: 'Supplier research',
    goal: 'Find the three largest suppliers of heat pumps in Germany.',
    task: 'List the three largest heat pump suppliers in Germany',
    doneWhen: 'each supplier has a source'
  },
  de: {
    name: 'Lieferantenrecherche',
    goal: 'Finde die drei größten Anbieter von Wärmepumpen in Deutschland.',
    task: 'Nenne die drei größten Wärmepumpen-Anbieter in Deutschland',
    doneWhen: 'jeder Anbieter hat eine Quelle'
  }
};

const created = [];
const restore = {};

defineWalkthrough({
  name: 'goal-runs',
  title: 'Let an agent work until its goal is reached',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    while (created.length > 0) {
      const removed = await request.delete(`/api/agents/${created.pop()}`);
      if (removed.status() === 401) return;
    }
    const back = Object.entries(restore).filter(([, on]) => on === false);
    if (back.length > 0) {
      const restored = await request.put('/api/admin/features', {
        data: Object.fromEntries(back)
      });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the features failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    const list = (await features.json()).features || [];
    for (const id of ['agents', 'goalRuns']) {
      restore[id] = list.find(feature => feature.id === id)?.enabled === true;
    }
    const switched = await page.request.put('/api/admin/features', {
      data: { agents: true, goalRuns: true }
    });
    expect(switched.ok()).toBe(true);
    const made = await page.request.post('/api/agents', {
      data: { name: text.name, goal: text.goal }
    });
    expect(made.status(), await made.text()).toBe(201);
    const agent = await made.json();
    created.push(agent.id);

    // 1 · Work until done in the composer of a chat with the agent.
    await d.step(1, 'Work until done');
    await page.goto(`/agents/${agent.id}/chats/new`);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    const toggle = page.getByTestId('goal-toggle').filter({ visible: true });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await d.click(toggle);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await d.type(
      page.getByLabel(t('agents.goal.doneWhen')).filter({ visible: true }),
      text.doneWhen
    );
    await d.type(input, text.task);
    await d.pause();
    await d.shot({
      slug: '01-goal-composer',
      title: 'A goal with "Done when"',
      description:
        'Work until done is on: the message is the goal, and Done when says how to tell that it is reached.'
    });

    // 2 · The agent works, is sent on once, and the goal is met.
    await d.step(2, 'The goal is checked after each answer');
    await d.click(page.getByRole('button', { name: t('chat.send') }).filter({ visible: true }));
    const continued = page
      .getByText(/E2E continued the goal/)
      .filter({ visible: true })
      .first();
    await expect(continued).toBeVisible({ timeout: 60_000 });
    const headline = page
      .getByRole('button', { name: new RegExp(t('toolActivity.goal.headline.met')) })
      .filter({ visible: true })
      .first();
    await expect(headline).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('goal-message-marker').filter({ visible: true })).toContainText(
      text.doneWhen
    );
    // The answer is drawn again when the run ends, which can close the
    // activity right after the click; open it again until the checks show.
    const rows = page.getByTestId('goal-check-row').filter({ visible: true });
    await expect(async () => {
      if ((await headline.getAttribute('aria-expanded')) !== 'true') await d.click(headline);
      await expect(rows).toHaveCount(2, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await d.point(rows.last());
    await d.pause();
    await d.shot({
      slug: '02-goal-met',
      title: 'Two checks, and the goal is met',
      description:
        'The first check found the goal not met yet and sent the agent on with the reason. The second found it met. The message is marked as the goal.'
    });
  }
});
