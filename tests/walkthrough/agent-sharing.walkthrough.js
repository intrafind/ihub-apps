// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough } from './kit.js';

/**
 * Share an agent: the owner (the demo admin) shares an agent with a colleague
 * (the demo user) from the agent's page. The colleague finds it under "Shared
 * with you" and opens it read-only, with a note that they chat with it as
 * themselves. The journey switches the feature `agents` on; the cleanup signs
 * in as the admin again, deletes the agent and restores the feature.
 */

const TEXTS = {
  en: { name: 'Team digest', goal: 'Every Monday, sum up what the team finished last week.' },
  de: {
    name: 'Team-Überblick',
    goal: 'Fasse jeden Montag zusammen, was das Team letzte Woche abgeschlossen hat.'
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
  name: 'agent-sharing',
  title: 'Share an agent with a colleague',
  looks: ['phone', 'de'],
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

    // 1 · The owner opens the agent and its share dialog.
    await page.goto(`/agents/${agent.id}`);
    await expect(page.getByRole('heading', { name: text.name })).toBeVisible();
    await d.step(1, 'Share an agent from its page');
    await d.click(page.getByRole('button', { name: t('agents.sharing.share') }));
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(t('agents.sharing.private'))).toBeVisible();

    // 2 · Find the colleague and add them; each share is "Can use".
    await d.step(2, 'Add a colleague: they can use the agent, not change it');
    await dialog.getByPlaceholder(t('prompts.share.search')).fill('Demo User');
    const result = dialog
      .getByRole('list', { name: t('prompts.share.results') })
      .getByRole('button')
      .filter({ hasText: 'Demo User' })
      .first();
    await expect(result).toBeVisible();
    await d.click(result);
    await expect(
      dialog.getByText(t('prompts.share.canUse'), { exact: true }).first()
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-share-dialog',
      title: 'Share agent',
      description:
        'The owner adds a colleague. Each share is "Can use": the colleague chats with the agent as themselves and cannot change it.'
    });
    await d.click(dialog.getByRole('button', { name: t('common.save') }));
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('agent-shared-with')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-shared-with-one',
      title: 'Shared with one person',
      description: 'The agent page now says how many people and groups it is shared with.'
    });

    // 3 · Handing the agent over is part of the same dialog.
    await d.click(page.getByRole('button', { name: t('agents.sharing.share') }));
    await expect(dialog.getByTestId('hand-over-agent')).toBeEnabled();
    await d.step(3, 'Hand the agent over to a new owner from the same dialog');
    await d.point(dialog.getByTestId('hand-over-agent'));
    await d.pause();
    await d.shot({
      slug: '03-owner',
      title: 'Hand over in the share dialog',
      description:
        'Under Owner, the owner hands the agent over to somebody else. The button waits while the share list has unsaved changes.'
    });
    await d.click(dialog.getByTestId('hand-over-agent'));
    await expect(
      dialog.getByRole('searchbox', { name: t('agents.handOver.search') })
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-hand-over',
      title: 'Choose the new owner',
      description: 'The owner searches for a colleague and confirms in the next step.'
    });
    // Cancel goes back to the share dialog; closing it leaves the agent as it was.
    await d.click(dialog.getByRole('button', { name: t('common.cancel') }));
    await expect(dialog.getByTestId('hand-over-agent')).toBeVisible();
    await d.click(dialog.getByRole('button', { name: t('common.cancel') }));
    await expect(dialog).toBeHidden();

    // 4 · The colleague finds it under "Shared with you".
    await signIn(page.request, USER);
    await page.goto('/agents');
    // The colleague's account has not confirmed the disclaimer yet.
    const accept = page.getByRole('button', { name: t('disclaimer.accept') });
    await accept
      .waitFor({ timeout: 4000 })
      .then(() => accept.click())
      .catch(() => {});
    const shared = page.getByRole('region', { name: t('agents.sharing.sharedWithYou') });
    await expect(shared.getByRole('link', { name: text.name })).toBeVisible();
    await d.step(4, 'The colleague finds it under Shared with you');
    await d.pause();
    await d.shot({
      slug: '05-shared-with-you',
      title: 'Shared with you',
      description:
        'On the colleague’s Agents page the agent is listed apart, with who shared it and that it runs as them.'
    });

    // 5 · Opened, it is read-only and says how it works for them.
    await d.click(shared.getByRole('link', { name: text.name }));
    await expect(page.getByTestId('agent-member-note')).toBeVisible();
    await expect(page.getByRole('button', { name: t('agents.sharing.share') })).toHaveCount(0);
    await d.step(5, 'The colleague chats with it as themselves');
    await d.pause();
    await d.shot({
      slug: '06-member-view',
      title: 'A shared agent, as the colleague sees it',
      description:
        'No Edit, Share or Delete: only the owner changes the agent. The note says that the colleague’s chats and memory stay their own.'
    });
  }
});
