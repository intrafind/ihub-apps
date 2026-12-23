// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin provides an agent to a group under Admin → Agents. The people in
 * the group find it on their Agents page as "Provided", run it as
 * themselves, and may change the fields the admin left open for themselves.
 *
 * The journey signs in as the demo admin and gives the agent to the group
 * Admins, so the same person sees both sides. It switches the feature
 * `agents` on; the cleanup deletes the provided agent and restores the
 * feature.
 */

const TEXTS = {
  en: { agent: 'Sales helper', goal: 'Answer questions about our offers and prices.' },
  de: { agent: 'Vertriebshilfe', goal: 'Beantworte Fragen zu unseren Angeboten und Preisen.' }
};

let featureWasOn = false;

defineWalkthrough({
  name: 'provided-agent',
  title: 'Provide an agent to a group',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    const list = await request.get('/api/admin/agents');
    if (list.status() === 401) return;
    if (list.ok()) {
      for (const agent of (await list.json()).items || []) {
        if (!Object.values(TEXTS).some(text => text.agent === agent.name)) continue;
        const removed = await request.delete(`/api/admin/agents/${agent.id}`);
        if (!removed.ok() && removed.status() !== 404) {
          throw new Error(`Deleting the provided agent failed: HTTP ${removed.status()}`);
        }
      }
    } else if (list.status() !== 403) {
      throw new Error(`Listing the provided agents failed: HTTP ${list.status()}`);
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok())
        throw new Error(`Restoring the feature failed: HTTP ${restored.status()}`);
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    featureWasOn =
      (await features.json()).items?.find(feature => feature.id === 'agents')?.enabled === true;
    expect((await page.request.put('/api/admin/features', { data: { agents: true } })).ok()).toBe(
      true
    );

    // 1 · Admin → Agents → Provide an agent: the agent form, with who can use it.
    await page.goto('/admin/agents/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('admin.agentEditor.newTitle') })
    ).toBeVisible();
    await d.step(1, 'Provide an agent under Admin → Agents');
    await page.getByLabel(t('agents.editor.name'), { exact: false }).first().fill(text.agent);
    await page.getByLabel(t('agents.editor.goal'), { exact: false }).first().fill(text.goal);
    const groups = page.getByTestId('provided-agent-groups');
    await d.click(groups.getByRole('button', { name: t('admin.agentEditor.addGroup') }));
    await d.click(groups.getByRole('option', { name: 'Admins', exact: true }));
    await page.keyboard.press('Escape');
    await d.click(page.getByRole('button', { name: new RegExp(`^${t('agents.editor.model')} `) }));
    await d.click(page.getByRole('option', { name: /with tools|mit Werkzeugen/ }));
    const open = page.getByTestId('provided-agent-open-fields');
    await d.click(open.getByRole('switch', { name: t('admin.agentEditor.open.model') }));
    await groups.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-provide',
      title: 'Provide an agent',
      description:
        'The same form as for your own agents, plus the groups that get it and what people may change for themselves. It runs as the person who uses it.'
    });

    // 2 · The list of provided agents.
    await d.step(2, 'The agent is provided');
    await d.click(page.getByRole('button', { name: t('agents.editor.create') }));
    await expect(page).toHaveURL(/\/admin\/agents\?tab=provided$/);
    const row = page.getByTestId('provided-agent-row').filter({ hasText: text.agent });
    await expect(row).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-list',
      title: 'Admin → Agents',
      description: 'Each provided agent with its groups and what people may change.'
    });

    // 3 · The people in the group find it on their Agents page.
    await d.step(3, 'People in the group find it on their Agents page');
    await page.goto('/agents');
    const region = page.getByRole('region', { name: t('agents.provided.heading') });
    await expect(region.getByRole('link', { name: text.agent })).toBeVisible();
    await region.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-agents-page',
      title: 'Provided for you',
      description: 'Provided agents are listed apart, labelled Provided. They run as you.'
    });

    // 4 · The agent's page: read-only, with the person's own settings.
    await d.step(4, 'Open it: it runs as you, with your own settings');
    await d.click(region.getByRole('link', { name: text.agent }));
    const settings = page.getByTestId('agent-user-settings');
    await expect(settings).toBeVisible();
    await settings.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '04-agent-page',
      title: 'Your settings',
      description:
        'Only an admin changes the agent. You may pick another model for your own chats, because the admin left the model open.'
    });
  }
});
