// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Agents and workflows on one page: one entry in the sidebar opens one list
 * with a filter, a search, one "New" button and a tab for the workflow runs.
 */

const PROVIDED = [
  [
    'walkthrough-one-list-brief',
    'Team brief',
    'Team-Kurzbericht',
    'Writes a short brief on a topic for your team.',
    'Schreibt einen kurzen Bericht zu einem Thema für Ihr Team.'
  ],
  [
    'walkthrough-one-list-check',
    'Contract check',
    'Vertragsprüfung',
    'Checks a contract against your rules.',
    'Prüft einen Vertrag anhand Ihrer Regeln.'
  ]
].map(([id, en, de, textEn, textDe]) => ({
  id,
  name: { en, de },
  description: { en: textEn, de: textDe },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { topic: { type: 'text', required: true, label: { en: 'Topic', de: 'Thema' } } }
    },
    {
      id: 'result',
      kind: 'write-result',
      title: { en: 'Write the result', de: 'Ergebnis schreiben' },
      name: 'result.md',
      template: '# {{topic}}',
      variables: { topic: 'input.topic' }
    }
  ],
  results: { result: 'steps.result.output.artifact.text' }
}));

const AGENTS = {
  en: [
    ['Weekly report', 'Write my Friday report from the tickets I closed.'],
    ['Contract watcher', 'Tell me which contracts end in the next 90 days.']
  ],
  de: [
    ['Wochenbericht', 'Schreibe meinen Freitagsbericht aus den erledigten Tickets.'],
    ['Vertragswächter', 'Sage mir, welche Verträge in 90 Tagen enden.']
  ]
};

const PERSONAL = {
  en: ['Meeting notes', 'Turns my notes into a list of tasks.'],
  de: ['Besprechungsnotizen', 'Macht aus meinen Notizen eine Aufgabenliste.']
};

const FEATURES = ['agents', 'workflows', 'userWorkflows'];
const created = [];
let before = null;

defineWalkthrough({
  name: 'agents-and-workflows',
  title: 'Agents and workflows on one page',
  looks: ['dark', 'de', 'phone'],
  cleanup: async ({ request }) => {
    while (created.length > 0) {
      const removed = await request.delete(created.pop());
      if (removed.status() === 401) return;
    }
    if (before) await request.put('/api/admin/features', { data: before });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const { request } = page;
    const { items } = await (await request.get('/api/admin/features')).json();
    before = Object.fromEntries(
      FEATURES.map(id => [id, items.find(feature => feature.id === id)?.enabled === true])
    );
    const on = await request.put('/api/admin/features', {
      data: Object.fromEntries(FEATURES.map(id => [id, true]))
    });
    expect(on.ok(), 'switch the features on').toBe(true);
    for (const workflow of PROVIDED) {
      await request.delete(`/api/workflows/${workflow.id}`);
      const saved = await request.post('/api/workflows', { data: workflow });
      expect(saved.status(), await saved.text()).toBe(201);
      created.push(`/api/workflows/${workflow.id}`);
    }
    for (const [name, goal] of AGENTS[look.language]) {
      const saved = await request.post('/api/agents', { data: { name, goal } });
      expect(saved.status(), await saved.text()).toBe(201);
      created.push(`/api/agents/${(await saved.json()).id}`);
    }
    const [name, description] = PERSONAL[look.language];
    const { steps, results } = PROVIDED[0];
    const saved = await request.post('/api/user-workflows', {
      data: {
        workflow: {
          name: { [look.language]: name },
          description: { [look.language]: description },
          schemaVersion: 2,
          steps,
          results
        }
      }
    });
    expect(saved.status(), await saved.text()).toBe(201);
    const own = await saved.json();
    created.push(`/api/user-workflows/${(own.workflow || own).id}`);

    // 1 · One entry in the sidebar opens the list.
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    if (look.isMobile) {
      await d.click(page.getByRole('button', { name: t('sidebar.openMenu') }));
      await expect(page.getByRole('dialog', { name: t('sidebar.navigation') })).toBeVisible();
    }
    const entry = page.getByTestId('sidebar-work').filter({ visible: true });
    await expect(entry).toHaveText(t('sidebar.agentsAndWorkflows'));
    await d.step(1, 'One entry for agents and workflows');
    await d.click(entry);
    await expect(
      page.getByRole('heading', { level: 1, name: t('agentsAndWorkflows.title') })
    ).toBeVisible();
    const yours = page.getByTestId('workflows-group-yours');
    await expect(yours.getByTestId('agent-card').first()).toBeVisible();
    await expect(yours.getByTestId('user-workflow-card').first()).toBeVisible();
    await expect(page.getByTestId('workflows-group-provided')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-one-list',
      title: 'Agents and workflows in one list',
      description:
        'One entry in the sidebar opens one list: what is yours, what is shared with you and what your organization provides. Each card says whether it is an agent or a workflow.'
    });

    // 2 · The filter.
    await d.step(2, 'Show only the agents');
    await d.click(page.getByTestId('show-agents'));
    await expect(page).toHaveURL(/show=agents$/);
    await expect(page.getByTestId('user-workflow-card')).toHaveCount(0);
    await d.pause();
    await d.shot({
      slug: '02-only-agents',
      title: 'Only the agents',
      description:
        'All, Agents and Workflows above the list narrow it. The address keeps the choice.'
    });
    await d.click(page.getByTestId('show-all'));

    // 3 · The search looks through both.
    const search = page.getByTestId('workflows-search');
    await d.type(search, look.language === 'de' ? 'vertrag' : 'contract');
    const matches = page.getByTestId('workflows-group-matches');
    await expect(matches.getByTestId('agent-card')).not.toHaveCount(0);
    await expect(matches.getByTestId('workflow-card')).not.toHaveCount(0);
    await d.step(3, 'One search finds both');
    await d.pause();
    await d.shot({
      slug: '03-search',
      title: 'One search for both',
      description: 'The search looks through the names and descriptions of agents and workflows.'
    });
    await search.fill('');

    // 4 · New offers what the person may create.
    await d.step(4, 'Create an agent or a workflow');
    await d.click(page.getByTestId('new-agent-or-workflow'));
    await expect(page.getByRole('menuitem', { name: t('agents.list.new') })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-new',
      title: 'New',
      description:
        'New offers what you may create: an agent, a workflow of your own and, for an admin, a workflow for the organization.'
    });
    await page.keyboard.press('Escape');

    // 5 · The runs have a tab of their own.
    await d.step(5, 'Your workflow runs');
    await d.click(page.getByTestId('workflows-tab-runs'));
    await expect(page).toHaveURL(/\/workflows\/runs$/);
    await d.pause();
    await d.shot({
      slug: '05-runs',
      title: 'Workflow runs',
      description: 'The second tab lists the runs of your workflows.'
    });
  }
});
