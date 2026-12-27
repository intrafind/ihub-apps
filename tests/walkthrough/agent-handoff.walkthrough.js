// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Hand a chat over to an agent: in a chat with an app the person opens
 * **More chat actions → Hand over to an agent**, chooses the agent and says
 * what it should do. The agent's new chat opens, says it was handed over,
 * from where and with how many files, and the task is sent as its first
 * message.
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
    file: 'travel-policy.txt',
    fileText: 'Economy class for flights under six hours. Hotels up to 150 EUR a night.'
  },
  de: {
    name: 'Reiseplaner',
    goal: 'Dienstreisen planen: Flüge, Hotel und Ablauf.',
    question: 'Welche Flüge gehen in der zweiten Maiwoche nach Lissabon?',
    task: 'Vergleiche die Direktflüge und schlage ein Hotel nahe beim Büro vor.',
    file: 'reiserichtlinie.txt',
    fileText: 'Economy für Flüge unter sechs Stunden. Hotels bis 150 EUR pro Nacht.'
  }
};

const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

const createdAgents = [];
const createdChats = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-handoff',
  title: 'Hand a chat over to an agent',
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
    const chatId = decodeURIComponent(page.url().split('/c/')[1]);
    createdChats.push(chatId);
    // A file of the chat, which goes with it.
    const uploaded = await page.request.post(`/api/chats/${encodeURIComponent(chatId)}/files`, {
      multipart: {
        file: { name: text.file, mimeType: 'text/plain', buffer: Buffer.from(text.fileText) }
      }
    });
    expect(uploaded.status()).toBe(201);

    await d.step(1, 'In a chat, open the menu and choose Hand over to an agent');
    await d.click(page.getByTestId('chat-header-more'));
    const entry = page.getByRole('menuitem', { name: t('agents.handoff.menu') });
    await expect(entry).toBeVisible();
    await d.point(entry);
    await d.pause();
    await d.shot({
      slug: '01-menu',
      title: 'Hand over to an agent',
      description:
        'The menu More chat actions of a chat offers Hand over to an agent once the chat has a message.'
    });

    // 2 · The dialog: the agent and what it should do.
    await d.step(2, 'Choose the agent and say what it should do');
    await d.click(entry);
    const dialog = page.getByTestId('handoff-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('radio', { name: new RegExp(text.name) })).toBeChecked();
    const task = dialog.getByLabel(t('agents.handoff.taskLabel'));
    await task.fill(text.task);
    await d.pause();
    await d.shot({
      slug: '02-dialog',
      title: 'Choose the agent',
      description:
        'The dialog says that the agent gets a copy of the conversation as it is now, with its files but without pictures, and reads it as information. The task is the first message of the agent’s chat.'
    });

    // 3 · The agent's chat: handed over, from where, and the task sent.
    await d.step(3, 'The agent goes on in a chat of its own');
    await d.click(dialog.getByRole('button', { name: t('agents.handoff.submit') }));
    await expect(page).toHaveURL(new RegExp(`/agents/${agent.id}/chats/[^/?]+`), {
      timeout: 30_000
    });
    const note = page.getByTestId('handoff-note');
    await expect(note).toBeVisible();
    await expect(note).toContainText(t('agents.handoff.noteFiles_one', { count: 1 }));
    await expect(page.getByTestId('agent-chat-line')).toContainText(t('agents.chat.kind.handoff'));
    await expect(shown(page, text.task)).toBeVisible({ timeout: 30_000 });
    await expect(shown(page, `E2E reply to: ${text.task}`)).toBeVisible({ timeout: 30_000 });
    await d.point(note);
    await d.pause();
    await d.shot({
      slug: '03-agent-chat',
      title: 'Handed over',
      description:
        'The agent’s new chat says Handed over, links to the chat it came from and says that its file was copied with it. The task was sent, and the agent answers. The first chat stays as it was.'
    });
  }
});
