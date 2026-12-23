// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough, signInByApi } from './kit.js';

/**
 * A colleague leaves and their account is deleted: the agents they shared stay,
 * paused, for 30 days. A person who uses one reads why it stands still; an
 * administrator gives it to a new owner, makes another one a provided agent,
 * and the new owner could hand it over themselves. Everything is real: the
 * journey makes the colleague and the agents, and deletes the account. The
 * cleanup removes the agents and restores the feature `agents`.
 */

const TEXTS = {
  en: {
    leaver: 'Alan Turing',
    numbers: 'Weekly numbers',
    contract: 'Contract check',
    goal: 'Do the job this agent is for.'
  },
  de: {
    leaver: 'Alan Turing',
    numbers: 'Wochenzahlen',
    contract: 'Vertragsprüfung',
    goal: 'Erledige die Aufgabe dieses Agenten.'
  }
};

const made = [];
let leaverId = null;
let featureWasOn = false;

defineWalkthrough({
  name: 'agents-leavers',
  title: 'What happens to the agents of a colleague who leaves',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await signInByApi({ request }, ADMIN);
    if (leaverId) {
      const gone = await request.delete(`/api/admin/auth/users/${leaverId}`);
      if (!gone.ok() && gone.status() !== 404) {
        throw new Error(`Deleting the account failed: HTTP ${gone.status()}`);
      }
      leaverId = null;
    }
    // Depending on how far the journey came, an agent belongs to nobody, to
    // the organization or to the demo user.
    for (const id of made) {
      await request.post(`/api/admin/agents/${id}/_provide`);
      await request.delete(`/api/admin/agents/${id}`);
    }
    if (made.length > 0) {
      await signInByApi({ request }, USER);
      for (const id of made.splice(0)) await request.delete(`/api/agents/${id}`);
      await signInByApi({ request }, ADMIN);
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok()) {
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

    // A colleague with two agents they share, whose account is then deleted.
    const leaver = {
      username: `leaver-${Date.now()}`,
      password: randomUUID()
    };
    const account = await request.post('/api/admin/auth/users', {
      data: { ...leaver, name: text.leaver, internalGroups: ['users'] }
    });
    expect(account.ok(), await account.text()).toBe(true);
    leaverId = (await account.json()).id;
    await signInByApi({ request }, leaver);
    for (const [name, shares] of [
      [text.numbers, [{ type: 'user', id: 'user_demo_user' }]],
      [text.contract, [{ type: 'group', id: 'users' }]]
    ]) {
      const created = await request.post('/api/agents', {
        data: { name, goal: text.goal, tools: { webSearch: false } }
      });
      expect(created.status(), await created.text()).toBe(201);
      const { id } = await created.json();
      made.push(id);
      const shared = await request.put(`/api/agents/${id}/shares`, { data: { shares } });
      expect(shared.ok(), await shared.text()).toBe(true);
    }
    const [numbers, contract] = made;
    await signInByApi({ request }, ADMIN);
    expect((await request.delete(`/api/admin/auth/users/${leaverId}`)).status()).toBe(204);
    leaverId = null;
    // What the account owned is cleaned up in the background.
    for (const id of made) {
      await expect
        .poll(
          async () =>
            (await (await request.get(`/api/admin/agents/${id}/overview`)).json()).paused?.noOwner,
          { timeout: 20_000 }
        )
        .toBe(true);
    }

    // The browser asks again after another account signed in.
    const acceptDisclaimer = async () => {
      const accept = page.getByRole('button', { name: t('disclaimer.accept') });
      await accept
        .waitFor({ timeout: 4000 })
        .then(() => accept.click())
        .catch(() => {});
    };

    // 1 · What a person sees who uses the agent.
    await signInByApi({ request }, USER);
    await page.goto(`/agents/${numbers}`);
    await acceptDisclaimer();
    await expect(page.getByTestId('agent-paused')).toBeVisible();
    await d.step(1, 'A colleague left. People who use their agent read why it is paused');
    await d.pause();
    await d.shot({
      slug: '01-paused',
      title: 'A shared agent whose owner left',
      description:
        'The page says that the account of the owner was deleted, and until when the agent is kept.'
    });

    // 2 · The administrator finds it on top of the list.
    await signInByApi({ request }, ADMIN);
    await page.goto('/admin/agents');
    await acceptDisclaimer();
    const overview = page.getByTestId('agents-overview');
    await expect(overview.getByRole('link', { name: text.numbers })).toBeVisible({
      timeout: 20_000
    });
    await overview.getByRole('link', { name: text.numbers }).scrollIntoViewIfNeeded();
    await d.step(2, 'Admin → Agents lists agents without an owner first, with the days left');
    await d.pause();
    await d.shot({
      slug: '02-no-owner',
      title: 'Agents without an owner',
      description: 'They come first in the list, with the number of days until they are deleted.'
    });

    // 3 · Its page offers two ways.
    await d.click(overview.getByRole('link', { name: text.numbers }));
    const card = page.getByTestId('ownerless-agent');
    await expect(card).toBeVisible();
    await d.step(3, 'Its page offers two ways: a new owner, or a provided agent');
    await d.pause();
    await d.shot({
      slug: '03-agent-page',
      title: 'An agent that needs a new owner',
      description:
        'The card says when the agent is deleted. Resume is not offered: somebody has to own the agent first.'
    });

    // 4 · Give it to a new owner.
    await d.click(card.getByRole('button', { name: t('admin.agents.ownerless.give') }));
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('searchbox').fill('Demo User');
    const found = dialog.getByRole('button').filter({ hasText: 'Demo User' }).first();
    await d.click(found);
    await d.click(
      dialog.getByRole('button', { name: t('agents.handOver.submitTo', { name: 'Demo User' }) })
    );
    await expect(dialog.getByText(t('agents.handOver.gone'))).toBeVisible();
    await d.step(4, 'The new owner gets no rights and no connections of the old one');
    await d.pause();
    await d.shot({
      slug: '04-give',
      title: 'Give the agent to a new owner',
      description: 'The second step says what the new owner gets and what was removed.'
    });
    await d.click(
      dialog.getByRole('button', { name: t('agents.handOver.submitTo', { name: 'Demo User' }) })
    );
    await expect(card).toHaveCount(0);
    await expect(page.getByRole('main').getByText('Demo User').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '05-new-owner',
      title: 'The agent works again',
      description: 'The new owner is named, and the agent is active.'
    });

    // 5 · Or make it a provided agent.
    await page.goto(`/admin/agents/${contract}`);
    await d.click(
      page
        .getByTestId('ownerless-agent')
        .getByRole('button', { name: t('admin.agents.ownerless.provide.action') })
    );
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await d.step(5, 'Or keep it for the groups it was shared with, as a provided agent');
    await d.pause();
    await d.shot({
      slug: '06-provide',
      title: 'Make it a provided agent',
      description: 'What changes when the agent belongs to the organization.'
    });
    await d.click(
      confirm.getByRole('button', { name: t('admin.agents.ownerless.provide.confirm') })
    );
    await expect(page.getByTestId('ownerless-agent')).toHaveCount(0);

    // 6 · Better before somebody leaves: the owner hands it over.
    await signInByApi({ request }, USER);
    await page.goto(`/agents/${numbers}`);
    await acceptDisclaimer();
    await expect(page.getByTestId('hand-over-agent')).toBeVisible({ timeout: 20_000 });
    await d.step(6, 'Before somebody leaves, they can hand over an agent themselves');
    await d.pause();
    await d.shot({
      slug: '07-hand-over',
      title: 'Hand over your own agent',
      description: 'The page of an agent has Hand over for its owner.'
    });
  }
});
