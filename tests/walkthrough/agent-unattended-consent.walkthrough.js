// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Let an agent act without asking when nobody is present: on the agent's
 * Scheduled tab the owner sees that its unattended runs skip what would send
 * anything out once they read content from outside, gives the consent after
 * typing the word the dialog shows, and sees who allowed it and when.
 *
 * The journey switches the feature `agents` on; the cleanup deletes the agent
 * and restores the feature.
 */

const TEXTS = {
  en: { name: 'Inbox digest', goal: 'Every morning, sum up new emails and send me the summary.' },
  de: {
    name: 'Posteingang-Überblick',
    goal: 'Fasse jeden Morgen neue E-Mails zusammen und schick mir die Zusammenfassung.'
  }
};

const created = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-unattended-consent',
  title: 'Let an agent act without asking when nobody is present',
  looks: ['phone', 'de'],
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

    // 1 · The Scheduled tab: by default a scheduled run asks before such steps.
    await page.goto(`/agents/${agent.id}?tab=scheduled`);
    const card = page.getByTestId('agent-unattended-consent');
    await expect(card.getByText(t('agents.consent.offText'))).toBeVisible();
    await d.step(1, 'By default the agent asks before sending and deleting');
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-asks-first',
      title: 'It asks before such steps',
      description:
        'When the agent runs while nobody is present and has read content from outside, a scheduled run asks the task’s owner before any step that sends something out or deletes something.'
    });

    // 2 · The dialog says what can go wrong and asks for the word.
    await d.step(2, 'Let it act without asking: type the word to confirm');
    await d.click(card.getByRole('button', { name: t('agents.consent.give') }));
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox').fill(t('agents.consent.token'));
    await d.pause();
    await d.shot({
      slug: '02-confirm',
      title: 'Let this agent act without asking?',
      description:
        'The dialog says that content from outside can hide instructions, and that the setting stops counting when a tool of the agent changes.'
    });

    // 3 · Given: who allowed it and when.
    await d.step(3, 'The card says who allowed it and when');
    await d.click(dialog.getByRole('button', { name: t('agents.consent.confirm') }));
    await expect(dialog).toBeHidden();
    await expect(card.getByText(t('agents.consent.onText'))).toBeVisible();
    await expect(card.getByRole('button', { name: t('agents.consent.withdraw') })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-allowed',
      title: 'Allowed',
      description:
        'The agent now acts without asking when nobody is present. Withdraw permission takes it back.'
    });
  }
});
