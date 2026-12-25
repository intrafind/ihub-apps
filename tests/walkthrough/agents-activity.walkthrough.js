// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An administrator reads what the agents did in 30 days: first on a new
 * installation, where no agent ran, then with a month of figures. No agent
 * runs on the demo server, so the figures are canned; the agent that is
 * opened is real. The cleanup deletes it and restores the feature `agents`.
 */

const TEXTS = {
  en: { provided: 'Supplier inbox', contract: 'Contract check', numbers: 'Weekly numbers' },
  de: { provided: 'Lieferanten-Postfach', contract: 'Vertragsprüfung', numbers: 'Wochenzahlen' }
};

const DAY_MS = 24 * 60 * 60 * 1000;
let agentPath = null;
let featureWasOn = false;

const ends = (done, person, failed, extra = {}) => ({
  done,
  nothing: 0,
  person,
  failed,
  stopped: 0,
  continued: 0,
  ...extra
});

/** 30 days up to today, fewer runs at the weekend and a bad day in the third week. */
function series(now) {
  return Array.from({ length: 30 }, (_, i) => {
    const day = new Date(now - (29 - i) * DAY_MS);
    const quiet = [0, 6].includes(day.getUTCDay());
    return {
      t: day.toISOString().slice(0, 10),
      ends: ends(
        quiet ? 6 : 22 + ((i * 7) % 9),
        quiet ? 0 : 2 + (i % 3),
        i === 20 ? 14 : quiet ? 0 : i % 3,
        { nothing: quiet ? 1 : 4, stopped: i % 5 === 0 ? 1 : 0 }
      )
    };
  });
}

defineWalkthrough({
  name: 'agents-activity',
  title: 'See what the agents did and what they used',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    if (agentPath) {
      const removed = await request.delete(agentPath);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
      agentPath = null;
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the feature failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    const { request } = page;
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await (await request.get('/api/admin/features')).json();
    featureWasOn = features.items?.find(feature => feature.id === 'agents')?.enabled === true;
    expect((await request.put('/api/admin/features', { data: { agents: true } })).ok()).toBe(true);
    const created = await request.post('/api/admin/agents', {
      data: {
        name: text.provided,
        goal: 'Do the job this agent is for.',
        tools: { webSearch: false },
        access: { groups: ['admins'] }
      }
    });
    expect(created.status(), await created.text()).toBe(201);
    const { id: provided } = await created.json();
    agentPath = `/api/admin/agents/${provided}`;

    // 1 · A new installation: the real answer.
    await page.goto('/admin/agents?tab=activity');
    await expect(page.getByText(t('admin.agents.activity.empty.title'))).toBeVisible({
      timeout: 20_000
    });
    await d.step(1, 'Admin → Agents → Activity, before an agent has run');
    await d.pause();
    await d.shot({
      slug: '01-empty',
      title: 'Activity on a new installation',
      description: 'No agent ran in the period. The page says from when runs are counted.'
    });

    const points = series(Date.now());
    const total = points.reduce(
      (sum, point) => {
        for (const key of Object.keys(sum)) sum[key] += point.ends[key];
        return sum;
      },
      ends(0, 0, 0)
    );
    const runs = Object.values(total).reduce((a, b) => a + b, 0);
    const models = [
      { id: 'main', name: 'Main model', tokens: 48_200_000, calls: 5200 },
      { id: 'small', name: 'Small model', tokens: 9_100_000, calls: 2100 },
      { id: 'backup', name: 'Backup model', tokens: 2_400_000, calls: 260 }
    ];
    const row = (id, name, kind, used, tokens, previousTokens, count, extra = {}) => ({
      agent: { id, name, kind },
      models: used.map(index => ({ id: models[index].id, name: models[index].name })),
      tokens,
      previousTokens,
      runs: count,
      tokensPerRun: id ? Math.round(tokens / count) : null,
      calls: count * 9,
      backupShare: 0,
      limit: null,
      ...extra
    });
    const rows = [
      row(provided, text.provided, 'provided', [0, 2], 31_400_000, 24_900_000, 410, {
        backupShare: 0.07,
        limit: {
          window: 'month',
          used: 15_800_000,
          limit: 20_000_000,
          percent: 79,
          resetAt: '2027-01-01T00:00:00.000Z',
          modelName: null
        }
      }),
      row(
        'agt_00000000000000000000000000000002',
        text.contract,
        'shared',
        [0],
        14_900_000,
        15_600_000,
        190
      ),
      row('agt_00000000000000000000000000000001', text.numbers, 'shared', [1], 6_300_000, 0, 120),
      row(null, null, 'private', [0, 1], 7_100_000, 5_200_000, runs - 720)
    ];
    const window = {
      range: '30d',
      granularity: 'day',
      from: `${points[0].t}T00:00:00.000Z`,
      to: new Date().toISOString(),
      generatedAt: new Date().toISOString(),
      tracking: true
    };
    await page.route('**/api/admin/agent-activity?**', route => {
      const one = new URL(route.request().url()).searchParams.get('agent');
      const all = {
        ...window,
        runs: { total: runs, previous: 640, ends: total },
        series: points,
        causes: [
          { category: 'model_unavailable', count: 17 },
          { category: 'tool', count: 9 },
          { category: 'no_access', count: 5 },
          { category: 'limit', count: total.failed - 31 }
        ],
        signals: {
          rejectedApprovals: 12,
          stoppedRuns: total.stopped,
          badRatings: 7,
          ratings: 64,
          averageRating: 4.1
        },
        tokens: { total: 59_700_000, previous: 45_700_000, perRun: 71_000 },
        models,
        agents: rows
      };
      if (!one) return route.fulfill({ json: all });
      return route.fulfill({
        json: {
          ...all,
          runs: { total: 410, previous: 320, ends: ends(331, 28, 21, { nothing: 24, stopped: 6 }) },
          causes: [
            { category: 'model_unavailable', count: 14 },
            { category: 'tool', count: 7 }
          ],
          agents: [rows[0]]
        }
      });
    });

    // 2 · A month of figures.
    await page.reload();
    const activity = page.getByTestId('agents-activity');
    await expect(activity.getByTestId('activity-runs')).toBeVisible({ timeout: 20_000 });
    await expect(activity.getByTestId('activity-over-time').locator('svg')).toBeVisible();
    await d.step(2, 'Runs per day by how they ended, and what people thought of it');
    await d.pause();
    await d.shot({
      slug: '02-activity',
      title: 'What the agents did in 30 days',
      description:
        'Runs, how they ended, and tokens against the period before. “Reported done” is what the agent says; refused approvals, stopped runs and bad ratings stand below the chart.'
    });

    // 3 · Why runs failed, and who uses the tokens.
    await activity.getByTestId('activity-agents').scrollIntoViewIfNeeded();
    await expect(activity.getByText(t('admin.agents.activity.unnamed'))).toBeVisible();
    await d.step(3, 'Why runs failed, and which models and agents use the tokens');
    await d.pause();
    await d.shot({
      slug: '03-tokens',
      title: 'Failures and tokens',
      description:
        'Why runs failed, tokens by model, and tokens by agent. Private and deleted agents are one row without a name.'
    });

    // 4 · One agent.
    await d.click(activity.getByRole('link', { name: text.provided }));
    await expect(page.getByTestId('agent-activity')).toContainText('79');
    await d.step(4, 'The page of an agent says how it ran and how near its limit it is');
    await d.pause();
    await d.shot({
      slug: '04-agent',
      title: 'The last 30 days of one agent',
      description:
        'Runs, why they failed, tokens per run, how often a backup model answered, and how much of the limit of its identity is used.'
    });
  }
});
