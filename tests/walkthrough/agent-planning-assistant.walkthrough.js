// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A new agent from the planning assistant template: the offer on the form for
 * a new agent, the filled form in planned mode, and the agent once created.
 * The journey switches `agents` and `agentPlannedMode` on; the cleanup deletes
 * the agent and switches back what was off.
 */

const FEATURES = ['agents', 'agentPlannedMode'];
const created = [];
const restore = {};

defineWalkthrough({
  name: 'agent-planning-assistant',
  title: 'Start an agent from the planning assistant',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    while (created.length > 0) {
      const removed = await request.delete(`/api/agents/${created.at(-1)}`);
      if (removed.status() === 401) return;
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
      created.pop();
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
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    const list = (await features.json()).items || [];
    for (const id of FEATURES) {
      restore[id] = list.find(feature => feature.id === id)?.enabled === true;
    }
    const switched = await page.request.put('/api/admin/features', {
      data: Object.fromEntries(FEATURES.map(id => [id, true]))
    });
    expect(switched.ok()).toBe(true);

    // 1 · The form for a new agent offers the template.
    await d.step(1, 'Start from a template');
    await page.goto('/agents/new');
    const offer = page.getByTestId('agent-templates');
    await expect(offer).toBeVisible();
    await offer.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(offer);
    await d.pause();
    await d.shot({
      slug: '01-template-offer',
      title: 'Start from a template',
      description:
        'The form for a new agent offers the Planning assistant: an agent that writes a plan first, carries it out step by step and checks the result.'
    });

    // 2 · The template fills the form: planned mode, goal and instructions.
    await d.step(2, 'The form is filled');
    await d.click(offer.getByRole('button', { name: t('agents.templates.use') }));
    await expect(offer).toBeHidden();
    const name = page.getByLabel(new RegExp(`^${t('agents.editor.name')}`));
    await expect(name).toHaveValue(t('agents.templates.planning-assistant.name'));
    const instructions = page.getByLabel(new RegExp(`^${t('agents.editor.instructions')}`));
    await instructions.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(instructions);
    await d.pause();
    await d.shot({
      slug: '02-filled-form',
      title: 'The form is filled',
      description:
        'Name, goal and instructions come from the template, in your language, with planned mode, web search and uploads on. Change anything before you create the agent.'
    });

    // 3 · Created: the agent is the person's own.
    await d.step(3, 'Your agent');
    const saved = page.waitForResponse(
      response => response.url().endsWith('/api/agents') && response.request().method() === 'POST'
    );
    await d.click(page.getByRole('button', { name: t('agents.editor.create') }));
    const response = await saved;
    expect(response.status()).toBe(201);
    created.push((await response.json()).id);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      t('agents.templates.planning-assistant.name')
    );
    await d.pause();
    await d.shot({
      slug: '03-agent-created',
      title: 'Your planning agent',
      description:
        'The agent is yours like any other. Send it a task and it writes a plan before it works.'
    });
  }
});
