// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough } from './kit.js';

/**
 * One memory for everyone: the owner of a shared agent (the demo admin)
 * chooses "Shared by everyone" under Memory in the agent's form and saves.
 * The colleague the agent is shared with (the demo user) opens its Memory tab
 * and reads the owner's memory without being able to change it. The journey
 * switches the feature `agents` on; the cleanup signs in as the admin again,
 * deletes the agent and restores the feature.
 */

const TEXTS = {
  en: {
    name: 'Team digest',
    goal: 'Every Monday, sum up what the team finished last week.',
    memory: 'Reports use the team template and go out on Monday morning.'
  },
  de: {
    name: 'Team-Überblick',
    goal: 'Fasse jeden Montag zusammen, was das Team letzte Woche abgeschlossen hat.',
    memory: 'Berichte nutzen die Team-Vorlage und gehen am Montagmorgen raus.'
  }
};

const created = [];
let featureWasOn = false;

async function signIn(request, user) {
  const response = await request.post('/api/auth/local/login', {
    data: { username: user.username, password: user.password }
  });
  expect(response.status(), `sign in as ${user.username}`).toBe(200);
}

defineWalkthrough({
  name: 'agent-shared-memory',
  title: 'Give a shared agent one memory for everyone',
  looks: ['de'],
  cleanup: async ({ request }) => {
    await signIn(request, ADMIN);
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
    const targets = await (await page.request.get('/api/agents/share-targets?q=user')).json();
    const colleague = (targets.users || []).find(user => /Demo User/.test(user.name || ''));
    expect(colleague, 'the demo user can be shared with').toBeTruthy();
    const shared = await page.request.put(`/api/agents/${agent.id}/shares`, {
      data: { shares: [{ type: 'user', id: colleague.id }] }
    });
    expect(shared.ok()).toBe(true);

    // 1 · The owner chooses one memory for everyone.
    await page.goto(`/agents/${agent.id}/edit`);
    const group = page.getByRole('group', { name: t('agents.editor.memoryScope.label') });
    await expect(group).toBeVisible();
    await group.scrollIntoViewIfNeeded();
    await d.step(1, 'Under Memory, choose Shared by everyone');
    await d.click(group.getByRole('radio', { name: t('agents.editor.memoryScope.shared') }));
    await d.pause();
    await d.shot({
      slug: '01-memory-choice',
      title: 'Whose memory a chat starts from',
      description:
        'One per person is the default. Shared by everyone gives everyone who uses the agent the owner’s memory, which only the owner changes.'
    });
    await d.click(page.getByRole('button', { name: t('agents.editor.save') }));
    await expect(page).toHaveURL(new RegExp(`/agents/${agent.id}$`));

    // 2 · The colleague reads it and cannot change it.
    await signIn(page.request, USER);
    await page.goto(`/agents/${agent.id}?tab=memory`);
    const accept = page.getByRole('button', { name: t('disclaimer.accept') });
    await accept
      .waitFor({ timeout: 4000 })
      .then(() => accept.click())
      .catch(() => {});
    const view = page.getByTestId('agent-memory-shared');
    await expect(view).toContainText(text.memory);
    await d.step(2, 'The colleague reads the shared memory and cannot change it');
    await d.pause();
    await d.shot({
      slug: '02-shared-memory-read-only',
      title: 'A shared memory, as the colleague sees it',
      description:
        'The Memory tab shows the owner’s memory with a note that everyone who uses the agent reads it and only its owner changes it. There is no box to edit and no Save.'
    });
  }
});
