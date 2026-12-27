// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The agent keeps its own notes: the owner (the demo admin) switches on
 * "Agent keeps its own notes" in the agent's form and saves. The Memory tab
 * then shows the agent's notes below the owner's memory, where the owner
 * corrects or clears them. The notes are seeded through the API, as an agent
 * would write them in a chat. The journey switches the feature `agents` on;
 * the cleanup deletes the agent and restores the feature.
 */

const TEXTS = {
  en: {
    name: 'Tender watch',
    goal: 'Check new public tenders for our products every morning.',
    memory: 'Only tenders in Germany and Austria. Skip tenders under 50,000 euros.',
    notes:
      '- Last checked: 21 December, 14 new tenders, 2 relevant.\n- City of Linz: tender closes on 30 January, reminder sent.'
  },
  de: {
    name: 'Ausschreibungs-Monitor',
    goal: 'Prüfe jeden Morgen neue öffentliche Ausschreibungen zu unseren Produkten.',
    memory: 'Nur Ausschreibungen in Deutschland und Österreich. Unter 50.000 Euro überspringen.',
    notes:
      '- Zuletzt geprüft: 21. Dezember, 14 neue Ausschreibungen, 2 relevant.\n- Stadt Linz: Frist endet am 30. Januar, Erinnerung gesendet.'
  }
};

const created = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-notes',
  title: 'Let an agent keep its own notes',
  looks: ['de'],
  cleanup: async ({ request }) => {
    while (created.length > 0) {
      const removed = await request.delete(`/api/agents/${created.pop()}`);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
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
    const made = await page.request.post('/api/agents', {
      data: { name: text.name, goal: text.goal }
    });
    expect(made.status()).toBe(201);
    const agent = await made.json();
    created.push(agent.id);
    const memory = await page.request.put(`/api/agents/${agent.id}/memory`, {
      data: { body: text.memory, expectedVersion: 0 }
    });
    expect(memory.ok()).toBe(true);

    // 1 · The owner switches the agent's own notes on.
    await page.goto(`/agents/${agent.id}/edit`);
    const accept = page.getByRole('button', { name: t('disclaimer.accept') });
    await accept
      .waitFor({ timeout: 4000 })
      .then(() => accept.click())
      .catch(() => {});
    const toggle = page.getByRole('switch', { name: t('agents.editor.ownNotes.label') });
    await expect(toggle).toBeVisible();
    // Centre the switch, so its hint stays clear of the form's sticky Save bar.
    await toggle.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.step(1, 'Switch on Agent keeps its own notes');
    await d.click(toggle);
    await expect(toggle).toBeChecked();
    await d.pause();
    await d.shot({
      slug: '01-own-notes-switch',
      title: 'The agent keeps its own notes',
      description:
        'Off by default. Switched on, the agent writes down facts and what it did last. Chats that read content from outside only propose notes.'
    });
    await d.click(page.getByRole('button', { name: t('agents.editor.save') }));
    await expect(page).toHaveURL(new RegExp(`/agents/${agent.id}$`));

    // The agent writes its notes in a chat; here they are written through the API.
    const notes = await page.request.put(`/api/agents/${agent.id}/memory/notes`, {
      data: { body: text.notes, expectedVersion: 0 }
    });
    expect(notes.ok()).toBe(true);

    // 2 · The Memory tab shows the owner's memory and the agent's notes.
    await page.goto(`/agents/${agent.id}?tab=memory`);
    const panel = page.getByTestId('agent-notes');
    await expect(panel.getByRole('textbox')).toHaveValue(text.notes);
    await panel.scrollIntoViewIfNeeded();
    await d.step(2, 'Read and correct the agent’s notes on the Memory tab');
    await d.pause();
    await d.shot({
      slug: '02-agent-notes',
      title: 'The agent’s notes beside your memory',
      description:
        'Your memory stays at the top and the agent never changes it. Below, the agent’s notes, which you correct or clear. Proposals from risky chats wait here for your approval.'
    });
  }
});
