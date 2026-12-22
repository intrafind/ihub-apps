// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The form for a new agent with many projects: what the agent is on one side,
 * its settings on the other. Projects, skills, connected systems and models are
 * picked from searchable lists, and the form shows only what was picked.
 */

const FEATURES = ['agents', 'agentPlannedMode', 'projects', 'userProjects', 'skills'];

const PROJECTS = [
  'iHub Documentation',
  'Meeting Knowledge Base',
  'IntraFind Website',
  'IT: Harbor migration',
  'IT: Helm',
  'IT: Version Control',
  'IT: Logging',
  'IT: Observability',
  'IT: Selenium',
  'IT: Internal Cluster',
  'IT: Harbor image registry',
  'IT: Kube Downscaler',
  'IT: Continuous Delivery',
  'IT: Change Management',
  'IT: AWS'
];

const TEXTS = {
  en: {
    name: 'Registry helper',
    goal: 'Answer questions about our container registry and keep the migration notes current.',
    instructions:
      'Look in the projects first and name the document an answer comes from.\nAsk before you change a ticket.'
  },
  de: {
    name: 'Registry-Helfer',
    goal: 'Beantworte Fragen zu unserer Container-Registry und halte die Notizen zur Migration aktuell.',
    instructions:
      'Sieh zuerst in den Projekten nach und nenne das Dokument, aus dem eine Antwort stammt.\nFrage, bevor du ein Ticket änderst.'
  }
};

const created = { projects: [], agents: [] };
let restore = {};

defineWalkthrough({
  name: 'agent-form',
  title: 'Set up an agent without long lists',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    for (const [kind, path] of [
      ['agents', '/api/agents'],
      ['projects', '/api/projects']
    ]) {
      while (created[kind].length > 0) {
        const removed = await request.delete(`${path}/${created[kind].pop()}`);
        if (removed.status() === 401) return;
        if (!removed.ok() && removed.status() !== 404) {
          throw new Error(`Deleting from ${path} failed: HTTP ${removed.status()}`);
        }
      }
    }
    const restored = await request.put('/api/admin/features', { data: restore });
    if (!restored.ok() && restored.status() !== 401) {
      throw new Error(`Restoring the features failed: HTTP ${restored.status()}`);
    }
    restore = {};
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    const { request } = page;
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    const items = (await features.json()).items || [];
    restore = Object.fromEntries(
      FEATURES.map(id => [id, items.find(feature => feature.id === id)?.enabled === true])
    );
    const switched = await request.put('/api/admin/features', {
      data: Object.fromEntries(FEATURES.map(id => [id, true]))
    });
    expect(switched.ok()).toBe(true);
    for (const name of PROJECTS) {
      const project = await request.post('/api/projects', { data: { name } });
      expect(project.status(), await project.text()).toBe(201);
      created.projects.push((await project.json()).id);
    }

    // 1 · The form: texts on one side, settings on the other.
    await d.step(1, 'A new agent');
    await page.goto('/agents/new');
    const projects = page.getByTestId('agent-projects');
    await expect(projects).toBeVisible();
    await d.type(page.getByLabel(new RegExp(`^${t('agents.editor.name')}`)), text.name);
    await d.type(page.getByLabel(new RegExp(`^${t('agents.editor.goal')}`)), text.goal);
    await page
      .getByLabel(new RegExp(`^${t('agents.editor.instructions')}`))
      .fill(text.instructions);
    await expect(page.getByText(PROJECTS[4])).toHaveCount(0);
    await d.pause();
    await d.shot({
      slug: '01-form',
      title: 'The form for a new agent',
      description:
        'What the agent is stands beside how it works and what it can use. No list is spelled out, and Create agent stays in reach.'
    });

    // 2 · Projects: search the list, tick, and only the picked ones show.
    await d.step(2, 'Add projects');
    await d.click(projects.getByRole('button', { name: t('agents.editor.tools.addProject') }));
    const search = projects.getByRole('combobox');
    await d.type(search, 'harbor');
    await expect(projects.getByRole('option')).toHaveCount(2);
    await d.click(projects.getByRole('option').first());
    await d.click(projects.getByRole('option').last());
    await d.pause();
    await d.shot({
      slug: '02-search-projects',
      title: 'Search the projects',
      description: 'Typing narrows the list. Ticked projects show at once above the button.'
    });
    await page.keyboard.press('Escape');
    await expect(projects.getByRole('listitem')).toHaveCount(2);

    // 3 · Connected systems: one row each, its actions in a dialog.
    await d.step(3, 'Add a connected system');
    const systems = page.getByTestId('agent-systems');
    await d.click(systems.getByRole('button', { name: t('agents.editor.tools.addSystem') }));
    await d.click(systems.getByRole('option', { name: /MCP/ }));
    await page.keyboard.press('Escape');
    const row = page.getByTestId('agent-system-e2e-diagrams');
    await expect(row).toBeVisible();
    await row.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(row);
    await d.pause();
    await d.shot({
      slug: '03-picked',
      title: 'Only what was picked',
      description:
        'The two projects and the connected system, each with a button to take it out. The system says how many of its actions are on.'
    });

    // 4 · The actions of the system.
    await d.step(4, 'Choose its actions');
    await d.click(row.getByRole('button', { name: /MCP/ }).first());
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('checkbox').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-actions',
      title: 'The actions of a system',
      description: 'The agent can call only the actions that are on. Nothing changes before Apply.'
    });
    await d.click(dialog.getByRole('button', { name: t('agents.editor.tools.apply') }));
    await expect(dialog).toBeHidden();

    // 5 · Skills: the same searchable list, by where they come from.
    await d.step(5, 'Add skills');
    const skills = page.getByTestId('agent-skills');
    await d.click(skills.getByRole('button', { name: t('agents.editor.tools.addSkill') }));
    await d.click(skills.getByRole('option', { name: /^docx/ }));
    await d.click(skills.getByRole('option', { name: /^interview-to-blog/ }));
    await skills.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '05-skills',
      title: 'Pick the skills',
      description:
        'The skills in a list that can be searched, each with what it is for. The ticked ones show above the button; All skills below lets the agent use every one.'
    });
    await page.keyboard.press('Escape');
    await expect(skills.getByRole('listitem')).toHaveCount(2);

    // 6 · The model, from a list that says what each one is for.
    await d.step(6, 'Choose a model');
    await d.click(page.getByRole('button', { name: new RegExp(`^${t('agents.editor.model')} `) }));
    await expect(page.getByRole('listbox', { name: t('agents.editor.model') })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '06-model',
      title: 'Choose a model',
      description: 'The models with their descriptions, in a list that can be searched.'
    });
    await d.click(page.getByRole('option', { name: /with tools|mit Werkzeugen/ }));

    // 7 · Created with exactly that.
    await d.step(7, 'Create the agent');
    const saved = page.waitForResponse(
      response => response.url().endsWith('/api/agents') && response.request().method() === 'POST'
    );
    await d.click(page.getByRole('button', { name: t('agents.editor.create') }));
    const agent = await (await saved).json();
    created.agents.push(agent.id);
    expect(agent.model).toBe('e2e-stub-tools');
    expect(agent.tools.projects).toHaveLength(2);
    expect(agent.tools.integrations.map(binding => binding.id)).toEqual(['e2e-diagrams']);
    expect(agent.tools.skills).toEqual([{ id: 'docx' }, { id: 'interview-to-blog' }]);
    // The chat of the agent runs with exactly those skills.
    const app = await (await request.get(`/api/apps/${agent.id}`)).json();
    expect(app.skills.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'docx',
      'interview-to-blog'
    ]);
    await expect(page.getByRole('heading', { level: 1, name: text.name })).toBeVisible();
    await d.pause();
  }
});
