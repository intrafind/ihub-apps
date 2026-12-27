// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough } from './kit.js';

/**
 * An admin lets a provided agent run its scheduled tasks as its own identity:
 * with groups and token limits of its own, and a colleague who reads its
 * chats. The colleague (the demo user, not in the agent's access groups)
 * finds it under "Provided for you" and opens it read-only.
 *
 * The journey switches the feature `agents` on; the cleanup signs in as the
 * admin again, deletes the provided agent and restores the feature.
 */

const TEXTS = {
  en: { agent: 'Weekly market report', goal: 'Every Monday, sum up the news about our market.' },
  de: {
    agent: 'Wöchentlicher Marktbericht',
    goal: 'Fasse jeden Montag die Nachrichten zu unserem Markt zusammen.'
  }
};

let featureWasOn = false;

async function signIn(request, user) {
  const response = await request.post('/api/auth/local/login', {
    data: { username: user.username, password: user.password }
  });
  expect(response.status(), `sign in as ${user.username}`).toBe(200);
}

defineWalkthrough({
  name: 'agent-own-identity',
  title: 'Let a provided agent run as its own identity',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    await signIn(request, ADMIN);
    const list = await request.get('/api/admin/agents');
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

    const addGroup = async (field, name) => {
      await field.getByRole('button', { name: t('admin.agentEditor.addGroup') }).click();
      await field.getByRole('option', { name, exact: true }).click();
      await page.keyboard.press('Escape');
    };

    // 1 · The agent form: Runs as → Its own identity, with groups, limits and readers.
    await page.goto('/admin/agents/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('admin.agentEditor.newTitle') })
    ).toBeVisible();
    await d.step(1, 'Let the agent run as its own identity');
    await page.getByLabel(t('agents.editor.name'), { exact: false }).first().fill(text.agent);
    await page.getByLabel(t('agents.editor.goal'), { exact: false }).first().fill(text.goal);
    await addGroup(page.getByTestId('provided-agent-groups'), 'Admins');
    const section = page.getByTestId('provided-agent-identity');
    await d.click(section.getByTestId('identity-own'));
    await addGroup(section.getByTestId('identity-groups'), 'Agents');
    const readers = section.getByTestId('identity-chat-access');
    await readers.getByLabel(t('admin.agentEditor.identity.readerUsers')).fill(USER.username);
    await section.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.pause();
    await d.shot({
      slug: '01-identity',
      title: 'Runs as its own identity',
      description:
        'Its scheduled tasks run with the groups chosen here and token limits of their own, never with a person’s rights. Groups with admin rights are not offered. The people named below read its chats.'
    });

    // 2 · The list says how it runs and how many read its chats.
    await d.step(2, 'Admin → Agents shows that it runs as itself');
    await d.click(page.getByRole('button', { name: t('agents.editor.create') }));
    await expect(page).toHaveURL(/\/admin\/agents\?tab=provided$/);
    const row = page.getByTestId('provided-agent-row').filter({ hasText: text.agent });
    await expect(row.getByTestId('provided-agent-own-identity')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-list',
      title: 'Admin → Agents',
      description:
        'The agent’s line says that it runs as its own identity, and how many read its chats.'
    });

    // 3 · The colleague finds it under "Provided for you" and opens it read-only.
    await signIn(page.request, USER);
    await page.goto('/agents');
    const accept = page.getByRole('button', { name: t('disclaimer.accept') });
    await accept
      .waitFor({ timeout: 4000 })
      .then(() => accept.click())
      .catch(() => {});
    const region = page.getByRole('region', { name: t('agents.provided.heading') });
    await expect(region.getByRole('link', { name: text.agent })).toBeVisible();
    await d.step(3, 'A colleague who reads its chats opens it');
    await d.click(region.getByRole('link', { name: text.agent }));
    await expect(page.getByTestId('agent-own-identity')).toBeVisible();
    await expect(page.getByTestId('agent-member-note')).toHaveText(t('agents.identity.readerNote'));
    await d.pause();
    await d.shot({
      slug: '03-reader',
      title: 'As the colleague sees it',
      description:
        'The colleague reads the chats of its scheduled tasks and answers when one waits for them, but starts no chats with it.'
    });
  }
});
