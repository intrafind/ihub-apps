// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Hand a chat over to an agent with `@`: in a chat with an app the person
 * writes the task, types `@` and the start of the agent's name, and picks the
 * agent from the list. The handoff dialog opens with that agent chosen and
 * the text as the task.
 *
 * The journey switches the feature `agents` on and creates the agent through
 * the API; the cleanup deletes the agent with its chats, the chat it started
 * from, and restores the feature.
 */

const TEXTS = {
  en: {
    name: 'Trip planner',
    goal: 'Plan business trips: flights, hotel and the schedule.',
    question: 'Which flights go to Lisbon in the second week of May?',
    task: 'Compare the direct flights and suggest a hotel near the office.',
    mention: '@Trip'
  },
  de: {
    name: 'Reiseplaner',
    goal: 'Dienstreisen planen: Flüge, Hotel und Ablauf.',
    question: 'Welche Flüge gehen in der zweiten Maiwoche nach Lissabon?',
    task: 'Vergleiche die Direktflüge und schlage ein Hotel nahe beim Büro vor.',
    mention: '@Reise'
  }
};

const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

const createdAgents = [];
const createdChats = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-mention',
  title: 'Hand a chat over to an agent with @',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    while (createdAgents.length > 0) {
      const removed = await request.delete(`/api/agents/${createdAgents.pop()}`);
      if (removed.status() === 401) return;
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
    }
    while (createdChats.length > 0) {
      const removed = await request.delete(`/api/chats/${createdChats.pop()}`);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the chat failed: HTTP ${removed.status()}`);
      }
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the feature failed: HTTP ${restored.status()}`);
      }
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
    createdAgents.push(agent.id);

    // 1 · A chat with an app, and the menu entry.
    await page.goto('/apps/chat');
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    // The composer can be reset once while the page settles: fill until the text stays.
    const send = page.getByRole('button', { name: t('common.send'), exact: true });
    await page.waitForLoadState('networkidle');
    await expect(async () => {
      await input.fill(text.question);
      await send.click({ timeout: 1000 });
      await expect(shown(page, text.question)).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await expect(shown(page, `E2E reply to: ${text.question}`)).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/apps\/chat\/c\/[^/]+$/, { timeout: 30_000 });
    createdChats.push(decodeURIComponent(page.url().split('/c/')[1]));

    await d.step(1, 'Write the task and type @ with the start of the agent’s name');
    await input.fill(`${text.task} ${text.mention}`);
    const option = page.getByRole('listitem').filter({ hasText: text.name }).first();
    await expect(option).toBeVisible();
    await expect(option).toContainText(t('mentions.agent'));
    await d.point(option);
    await d.pause();
    await d.shot({
      slug: '01-mention',
      title: 'The agent in the @ list',
      description:
        'Typing @ lists the agents the chat can go to, next to the app’s workflows and integrations.'
    });

    await d.step(2, 'Pick the agent: the handoff opens with the task');
    await d.click(option);
    const dialog = page.getByTestId('handoff-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('radio', { name: new RegExp(text.name) })).toBeChecked();
    await expect(dialog.getByLabel(t('agents.handoff.taskLabel'))).toHaveValue(text.task);
    await d.pause();
    await d.shot({
      slug: '02-dialog',
      title: 'Ready to hand over',
      description:
        'The agent is chosen and the text written before @ is its task. Hand over sends it as the first message of the agent’s chat.'
    });
  }
});
