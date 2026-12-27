// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An administrator sees every agent of the installation, opens a provided one,
 * makes a private one ask again before it sends something out, and a person
 * reads in the agent form what administrators see. The demo server has no
 * connected systems and one account, so the list is canned; both agents that
 * are opened are real, with canned systems. The cleanup deletes them and
 * restores the feature `agents`.
 */

const TEXTS = {
  en: {
    provided: 'Supplier inbox',
    own: 'Meeting notes',
    goal: 'Do the job this agent is for.',
    contract: 'Contract check',
    numbers: 'Weekly numbers',
    help: 'Onboarding help',
    mail: 'Mail',
    contracts: 'Contracts',
    warehouse: 'Data warehouse',
    calendar: 'Calendar'
  },
  de: {
    provided: 'Lieferanten-Postfach',
    own: 'Besprechungsnotizen',
    goal: 'Erledige die Aufgabe dieses Agenten.',
    contract: 'Vertragsprüfung',
    numbers: 'Wochenzahlen',
    help: 'Hilfe zum Einstieg',
    mail: 'E-Mail',
    contracts: 'Verträge',
    warehouse: 'Data Warehouse',
    calendar: 'Kalender'
  }
};

const made = [];
let featureWasOn = false;

const system = (id, name, effect, outside = false) => ({
  id,
  name,
  available: true,
  effect,
  outside
});

defineWalkthrough({
  name: 'agents-overview',
  title: 'See every agent and what it can reach',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    while (made.length > 0) {
      const removed = await request.delete(made.at(-1));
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
    const create = async (path, data) => {
      const created = await request.post(path, { data });
      expect(created.status(), await created.text()).toBe(201);
      const { id } = await created.json();
      made.push(`${path}/${id}`);
      return id;
    };
    const provided = await create('/api/admin/agents', {
      name: text.provided,
      goal: text.goal,
      tools: { webSearch: false },
      access: { groups: ['admins'] }
    });
    const own = await create('/api/agents', {
      name: text.own,
      goal: text.goal,
      tools: { webSearch: false }
    });
    const consent = await request.put(`/api/agents/${own}/unattended-consent`, {
      data: { confirm: true }
    });
    expect(consent.ok(), await consent.text()).toBe(true);

    const mail = system('mail', text.mail, 'write', true);
    const calendar = system('calendar', text.calendar, 'write');
    const effectOf = systems => {
      if (systems.some(entry => entry.effect === 'write')) return 'write';
      return systems.length > 0 ? 'read' : 'none';
    };
    const reachOf = systems => ({
      effect: effectOf(systems),
      canChange: systems.some(entry => entry.effect === 'write'),
      outside: systems.some(entry => entry.outside),
      systems,
      webSearch: false,
      projects: 0,
      subAgents: true,
      ownIdentity: false,
      withoutAsking: false
    });
    const row = (id, name, kind, owner, systems, extra = {}) => ({
      id,
      name,
      kind,
      owner,
      paused: null,
      model: { id: 'main', name: 'Main model', available: true },
      reach: { ...reachOf(systems), ...extra.reach },
      sharedWith: extra.sharedWith || { people: 0, groups: 0 },
      version: 2,
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-20T08:00:00.000Z',
      ...(extra.paused ? { paused: extra.paused } : {})
    });
    // An administrator sees the owner's user id, not the name.
    const person = (id, state = 'active') => ({ id, state });
    const rows = [
      row(
        'agt_00000000000000000000000000000001',
        text.numbers,
        'shared',
        person('a.turing', 'gone'),
        [system('warehouse', text.warehouse, 'read')],
        {
          sharedWith: { people: 8, groups: 0 },
          paused: { pausedAt: '2026-12-19T08:00:00.000Z', pausedBy: 'Admin', reason: '-' }
        }
      ),
      row(
        'agt_00000000000000000000000000000002',
        text.contract,
        'shared',
        person('g.hopper'),
        [system('contracts', text.contracts, 'write')],
        { sharedWith: { people: 3, groups: 1 } }
      ),
      row(own, text.own, 'private', person('a.lovelace'), [calendar], {
        reach: { withoutAsking: true }
      }),
      row(provided, text.provided, 'provided', null, [mail]),
      row('agt_00000000000000000000000000000003', text.help, 'provided', null, [])
    ];
    await page.route('**/api/admin/agents?**', route => {
      const query = new URL(route.request().url()).searchParams;
      if (query.get('view') !== 'overview') return route.continue();
      const items = rows.filter(
        entry => query.get('filter') !== 'canChange' || entry.reach.canChange
      );
      return route.fulfill({
        json: {
          items,
          nextCursor: null,
          counts: {
            matching: items.length,
            total: 5,
            provided: 2,
            shared: 2,
            private: 1,
            canChange: 3,
            withoutAsking: 1,
            withoutAskingOutside: 0,
            paused: 1,
            noOwner: 1
          }
        }
      });
    });
    const problem = (kind, cause, since, solver, count = 1) => ({
      kind,
      cause,
      since,
      count,
      runId: null,
      solver,
      adminsToldAt: null
    });
    const failing = problem('failing', 'tool', '2026-12-20T06:00:00.000Z', 'administrators', 3);
    const listed = ({ id, name, kind, owner }, found) => ({
      agent: { id, name, kind },
      owner,
      ...found
    });
    await page.route('**/api/admin/agent-health', route =>
      route.fulfill({
        json: {
          items: [
            listed(rows[3], failing),
            listed(rows[1], problem('waiting', 'person', '2026-12-19T13:00:00.000Z', 'asked')),
            listed(
              rows[0],
              problem('silent', 'sign_in_needed', '2026-12-18T07:00:00.000Z', 'owner')
            )
          ],
          nextCursor: null,
          figures: {
            needAttention: 3,
            privateWithProblem: 1,
            running: 7,
            waiting: 3,
            withoutAsking: 1
          }
        }
      })
    );
    const outage = {
      id: 'out-000000000000000000000001',
      modelId: 'main',
      modelName: 'Main model',
      startedAt: '2026-12-20T05:30:00.000Z',
      lastFailureAt: '2026-12-20T09:10:00.000Z',
      failed: 14,
      waiting: 2,
      restartable: 11,
      leftOut: { may_have_changed: 2, later_success: 1 }
    };
    let restarted = false;
    await page.route('**/api/admin/agent-outages?**', route =>
      route.fulfill({
        json: {
          items: [
            restarted
              ? { ...outage, waiting: 13, restartable: 0, leftOut: { already_restarted: 11 } }
              : outage
          ],
          nextCursor: null
        }
      })
    );
    await page.route('**/api/admin/agent-outages/*/_restart', route => {
      restarted = true;
      return route.fulfill({ status: 202, json: { started: 11, leftOut: outage.leftOut } });
    });
    // The real answers, with the systems the demo server does not have.
    for (const [id, systems] of [
      [provided, [mail]],
      [own, [calendar]]
    ]) {
      await page.route(`**/api/admin/agents/${id}/overview**`, async route => {
        const answer = await (await route.fetch()).json();
        await route.fulfill({
          json: {
            ...answer,
            ...(id === provided ? { problems: [failing] } : {}),
            reach: { ...reachOf(systems), withoutAsking: Boolean(answer.consent) }
          }
        });
      });
    }

    // 1 · Every agent.
    await page.goto('/admin/agents');
    const overview = page.getByTestId('agents-overview');
    const attention = page.getByTestId('agents-attention');
    await expect(attention.getByRole('link', { name: text.provided })).toBeVisible({
      timeout: 20_000
    });
    await expect(overview.getByRole('link', { name: text.own })).toBeVisible();
    await d.step(1, 'Admin → Agents says what needs attention, and lists every agent');
    await d.pause();
    await d.shot({
      slug: '01-overview',
      title: 'What needs attention, and every agent',
      description:
        'First the agents with a problem: what is wrong, since when, and who can solve it. Then provided, shared and private agents with their owner, state, reach and model. The owner is shown by user ID, not by name. Agents without an owner come first. Instructions, memory and chats are never shown.'
    });

    // A model outage: start again what stopped.
    const outages = page.getByTestId('model-outages');
    await d.click(outages.getByTestId(`restart-${outage.id}`));
    const restart = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(restart).toBeVisible();
    await d.step(2, 'After a model outage, start the runs again that changed nothing');
    await d.pause();
    await d.shot({
      slug: '02-restart',
      title: 'Start runs again after a model outage',
      description: 'How many runs start, and which are left out and why.'
    });
    await d.click(restart.getByRole('button', { name: t('admin.agents.outages.confirm.button') }));
    await expect(outages.getByText(t('admin.agents.outages.nothing'))).toBeVisible();

    // 3 · Only those that can change something.
    await d.click(page.getByTestId('agents-card-canChange'));
    await expect(overview.getByRole('link', { name: text.help })).toHaveCount(0);
    await d.step(3, 'A figure narrows the list to what it counts');
    await d.pause();
    await d.shot({
      slug: '03-can-change',
      title: 'Agents that can change other systems',
      description: 'Each figure above the list is also a filter.'
    });

    // 4 · The page of a provided agent.
    await d.click(attention.getByRole('link', { name: text.provided }));
    await expect(page.getByTestId('agent-reach').getByText(text.mail)).toBeVisible();
    await d.step(4, 'Open an agent: what it can reach, how it starts, what it changed');
    await d.pause();
    await d.shot({
      slug: '04-provided-agent',
      title: 'The page of a provided agent with a problem',
      description:
        'The problem first, then what the agent can reach, how it starts, its versions and what it changed, with Edit and Pause agent.'
    });

    // 5 · A private agent: no use, and the permission can be withdrawn.
    await page.goto(`/admin/agents/${own}`);
    await expect(page.getByText(t('admin.agents.page.usePrivate'))).toBeVisible();
    await d.step(5, 'A private agent shows no use, and its permission can be withdrawn');
    await d.pause();
    await d.shot({
      slug: '05-private-agent',
      title: 'The page of a private agent',
      description:
        'The same page without any figures of use. Withdraw takes back the permission to act without asking.'
    });
    await d.click(page.getByTestId('withdraw-consent'));
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '06-withdraw',
      title: 'Make the agent ask again',
      description: 'Only the owner can allow it again.'
    });
    await d.click(dialog.getByRole('button', { name: t('admin.agents.page.withdraw.confirm') }));
    await expect(page.getByText(t('admin.agents.page.asks'))).toBeVisible();

    // 6 · What a person reads when they make an agent.
    await page.goto('/agents/new');
    await expect(page.getByTestId('agent-admins-see')).toBeVisible({ timeout: 20_000 });
    await d.step(6, 'The agent form tells people what administrators see');
    await d.pause();
    await d.shot({
      slug: '07-agent-form',
      title: 'What administrators see',
      description: 'The form of a personal agent says what administrators see of it.'
    });
  }
});
