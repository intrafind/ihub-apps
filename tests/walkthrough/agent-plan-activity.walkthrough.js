// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * What a running plan does, step by step: the plan card in the agent's chat
 * lists under each step the tools it calls, the chat opened again shows the
 * same, and so does the page of the run. The stand-in model writes the plan
 * and holds the second step (`tests/config/e2e-scripts.mjs`, scripts
 * `agent-plan-activity` and `plan-step-draw-held`) until the journey lets it go.
 */

const TEXTS = {
  en: { name: 'Process helper', goal: 'Describe our processes.', task: 'Draw our order process' },
  de: {
    name: 'Prozesshelfer',
    goal: 'Beschreibe unsere Prozesse.',
    task: 'Zeichne unseren Bestellprozess'
  }
};

const INTEGRATION = 'e2e-diagrams';
const FEATURES = ['agents', 'agentPlannedMode', 'workflows'];
const LLM = `http://localhost:${process.env.E2E_WALKTHROUGH_LLM_PORT || 8987}`;
const created = [];
const restore = {};

defineWalkthrough({
  name: 'agent-plan-activity',
  title: 'See what each step of a running plan does',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await request.post(`${LLM}/__release/plan-step-draw`);
    while (created.length > 0) {
      const removed = await request.delete(`/api/agents/${created.pop()}`);
      if (removed.status() === 401) return;
    }
    await request.put(`/api/admin/integrations/installed/${INTEGRATION}/approval`, {
      data: { approval: null }
    });
    const back = Object.entries(restore).filter(([, on]) => on === false);
    if (back.length > 0) {
      await request.put('/api/admin/features', { data: Object.fromEntries(back) });
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    const request = page.request;
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = (await (await request.get('/api/admin/features')).json()).items || [];
    for (const id of FEATURES) {
      restore[id] ??= features.find(feature => feature.id === id)?.enabled === true;
    }
    const switched = await request.put('/api/admin/features', {
      data: Object.fromEntries(FEATURES.map(id => [id, true]))
    });
    expect(switched.ok()).toBe(true);
    const approval = await request.put(
      `/api/admin/integrations/installed/${INTEGRATION}/approval`,
      { data: { approval: { default: 'never' } } }
    );
    expect(approval.ok(), await approval.text()).toBe(true);
    const made = await request.post('/api/agents', {
      data: {
        name: text.name,
        goal: text.goal,
        mode: 'planned',
        tools: { integrations: [{ id: INTEGRATION, actions: ['draw_flow'] }] }
      }
    });
    expect(made.status(), await made.text()).toBe(201);
    const agent = await made.json();
    created.push(agent.id);

    // 1 · The running plan: what each step does.
    await d.step(1, 'See what each step does');
    await page.goto(`/agents/${agent.id}/chats/new`);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.type(input, `${text.task} e2e-script:agent-plan-activity`);
    await d.click(page.getByRole('button', { name: t('chat.send') }).filter({ visible: true }));
    const plan = page.getByTestId('plan-card').filter({ visible: true });
    const active = plan.getByTestId('step-activity-next');
    await expect(active).toBeVisible({ timeout: 60_000 });
    await expect(active).toContainText('Draw a flow');
    await expect(plan.getByTestId('step-activity-today')).toBeVisible();
    await plan.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(active);
    await d.pause();
    await d.shot({
      slug: '01-steps-at-work',
      title: 'Each step says what it does',
      description:
        'The plan in the answer lists under each step the tools and connected systems it uses, as the activity of a chat does. The running step is open; a finished one is one line you can open.'
    });

    // 2 · Leaving and coming back.
    await d.step(2, 'Come back to the chat while the plan runs');
    await expect(page).toHaveURL(/\/chats\/(?!new)|\/c\//);
    const chatUrl = page.url();
    await page.goto('/agents');
    await d.pause();
    await page.goto(chatUrl);
    await expect(active).toBeVisible({ timeout: 30_000 });
    await expect(active).toContainText('Draw a flow');
    await plan.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(plan);
    await d.pause();
    await d.shot({
      slug: '02-back-in-the-chat',
      title: 'The plan is still there when you come back',
      description:
        'The chat was left and opened again while the plan runs. It shows the plan with its steps and what the running step does, not the last search before the plan.'
    });

    // 3 · The page of the run.
    await d.step(3, 'The page of the run shows the same');
    const runs = await (await request.get('/api/workflows/my-executions')).json();
    const list = runs.items || runs.executions || runs;
    const runId = (list.find(run => run.status === 'running') || list[0]).executionId;
    await page.goto(`/workflows/runs/${runId}`);
    const steps = page.getByTestId('run-plan');
    await expect(steps.getByTestId('step-activity-next')).toBeVisible();
    await d.point(steps);
    await d.pause();
    await d.shot({
      slug: '03-run-page',
      title: 'The same on the page of the run',
      description:
        'Under Steps the page of the run shows what each step does. Select a step to also see what it read and returned.'
    });

    // 4 · Finished: one line per step, which opens.
    await d.step(4, 'Look into a finished step');
    expect((await request.post(`${LLM}/__release/plan-step-draw`)).ok()).toBe(true);
    await page.goto(chatUrl);
    await expect(plan.getByTestId('plan-summary')).toHaveText(
      t('plan.stepsDone').replace('{{done}}', '4').replace('{{total}}', '4'),
      { timeout: 60_000 }
    );
    await d.click(active.getByRole('button').first());
    await plan.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '04-finished',
      title: 'What a finished step did',
      description:
        'After the plan has finished, each step keeps what it did, with the tokens and tool calls it used. Technical details shows the tool, its values and how long it took.'
    });

    // 5 · What the chat and the run used in all.
    await d.step(5, 'See what the chat and the run used');
    await expect(plan.getByTestId('plan-usage')).toBeVisible();
    await page.getByTestId('context-usage-button').filter({ visible: true }).click();
    await expect(page.getByTestId('chat-tool-calls')).toBeVisible();
    await d.point(page.getByTestId('chat-tokens'));
    await d.pause();
    await d.shot({
      slug: '05-chat-total',
      title: 'The chat in all',
      description: 'The panel of the ring counts the tokens and the tool calls of the whole chat.'
    });
    await page.goto(`/agents/${agent.id}?tab=chats`);
    const usage = page.getByTestId('agent-chat-usage').first();
    await expect(usage).toBeVisible();
    await d.point(usage);
    await d.pause();
    await d.shot({
      slug: '06-agent-chats',
      title: 'Each chat of the agent',
      description: 'The list of chats on the page of the agent says what each chat used.'
    });
    await page.goto('/workflows/runs');
    const runUsage = page.getByTestId('my-run-usage').first();
    await expect(runUsage).toBeVisible();
    await d.point(runUsage);
    await d.pause();
    await d.shot({
      slug: '07-my-runs',
      title: 'Each run of a workflow',
      description: 'My Executions says the same for every run that has ended.'
    });
    await page.goto(`/workflows/runs/${runId}`);
    await expect(steps.getByTestId('run-plan-usage')).toBeVisible();
    await d.click(steps.getByRole('button').first());
    await expect(steps.getByTestId('step-usage-today')).toBeVisible();
    await steps.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(steps.getByTestId('run-plan-usage'));
    await d.pause();
    await d.shot({
      slug: '08-run-used',
      title: 'What the run used',
      description: 'The page of the run shows the tokens and tool calls in all, and for each step.'
    });
  }
});
