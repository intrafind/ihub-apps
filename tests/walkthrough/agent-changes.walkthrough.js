// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An administrator reads what one agent changed in connected systems, narrows
 * the record to the actions that failed, and exports it. The demo server has
 * no connected system, so the entries of the record are canned; the agent and
 * the rest of the page are real. The cleanup deletes the agent and restores
 * the feature `agents`.
 */

const TEXTS = {
  en: {
    name: 'Ticket triage',
    goal: 'Sort new support tickets and assign them to the right team.',
    tools: ['Add comment', 'Change assignee', 'Send message', 'Close ticket', 'Delete attachment']
  },
  de: {
    name: 'Ticket-Verteilung',
    goal: 'Sortiere neue Support-Tickets und weise sie dem richtigen Team zu.',
    tools: [
      'Kommentar hinzufügen',
      'Bearbeiter ändern',
      'Nachricht senden',
      'Ticket schließen',
      'Anhang löschen'
    ]
  }
};

const JIRA = { id: 'jira', name: 'Jira' };
const TEAMS = { id: 'teams', name: 'Microsoft Teams' };
const GRACE = { kind: 'person', name: 'Grace Hopper' };

/** Newest first: [tool, system, side effect, allowed by, result, on behalf of, origin]. */
const ENTRIES = [
  [0, JIRA, 'write', 'not_needed', 'succeeded', GRACE, 'schedule'],
  [1, JIRA, 'write', 'rule', 'succeeded', GRACE, 'schedule'],
  [2, TEAMS, 'write', null, 'held', GRACE, 'schedule'],
  [3, JIRA, 'write', 'approved', 'failed', GRACE, 'person'],
  [4, JIRA, 'destructive', null, 'refused', { kind: 'person', name: null }, 'person'],
  [1, JIRA, 'write', 'without_asking', 'succeeded', { kind: 'agent', name: null }, 'webhook']
];

const made = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-changes',
  title: 'See what an agent changed',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    while (made.length > 0) {
      const removed = await request.delete(`/api/admin/agents/${made.at(-1)}`);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
      made.pop();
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
      data: { name: text.name, goal: text.goal, access: { groups: ['admins'] } }
    });
    expect(created.status(), await created.text()).toBe(201);
    const { id } = await created.json();
    made.push(id);
    await page.route(`**/api/admin/agents/${id}/changes?**`, route => {
      const wanted = new URL(route.request().url()).searchParams.get('result');
      return route.fulfill({
        json: {
          items: ENTRIES.map(
            ([tool, integration, sideEffect, allowedBy, result, actsAs, from], i) => ({
              id: `c${i}`,
              ts: new Date(Date.UTC(2026, 11, 22, 14 - i * 2, 5)).toISOString(),
              agentId: id,
              agentVersion: 3,
              agentName: text.name,
              actsAs,
              integration,
              tool: { id: `t${tool}`, name: text.tools[tool] },
              sideEffect,
              allowedBy,
              result,
              runId: `run-7f3a91c2-${i}`,
              parentRunId: null,
              origin: from
            })
          ).filter(entry => !wanted || entry.result === wanted),
          nextCursor: null,
          agent: { id, name: text.name, deleted: false }
        }
      });
    });

    // 1 · From the agent's row to its record.
    await page.goto('/admin/agents?tab=provided');
    await d.step(1, 'Open Admin → Agents and choose What it changed');
    const open = page.getByRole('link', {
      name: t('admin.agentChanges.openNamed', { name: text.name })
    });
    await expect(open).toBeVisible({ timeout: 20_000 });
    await d.pause();
    await d.shot({
      slug: '01-agents',
      title: 'Admin → Agents',
      description: 'Each agent has a link to the record of what it changed.'
    });
    await d.click(open);
    const record = page.getByTestId('agent-changes');
    await expect(record.getByText(text.tools[4])).toBeVisible({ timeout: 20_000 });
    await d.step(2, 'Read what it did, where, for whom and who allowed it');
    await d.pause();
    await d.shot({
      slug: '02-record',
      title: 'What the agent changed',
      description:
        'One line per action that may have changed something: when, where, on whose behalf, who allowed it and what came of it. Never what was written or sent.'
    });

    // 2 · Only what failed.
    await record
      .getByLabel(t('admin.agentChanges.filters.result'), { exact: true })
      .selectOption('failed');
    await expect(record.getByText(text.tools[4])).toHaveCount(0);
    await d.step(3, 'Show only the actions that failed');
    await d.pause();
    await d.shot({
      slug: '03-failed',
      title: 'Only what failed',
      description: 'The filters narrow the record; the CSV export takes the same filters.'
    });
  }
});
