// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A chat with one of your agents, on its own page: `/agents/{agentId}/chats/new`.
 * The line above the chat says whose agent it is and that it runs as you. The
 * first message keeps the chat under the agent's address, and the agent's name
 * opens the agent's page. The journey switches
 * the preview feature `agents` on and creates the agent through the API; the
 * cleanup deletes the agent with its chats and switches the feature back.
 */

/** The message of the journey, in the language of the look. */
const QUESTIONS = {
  en: 'What is on my list this week?',
  de: 'Was steht diese Woche an?'
};

const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

let agentId = null;
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-chat',
  title: 'Chat with one of your agents',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    if (agentId) {
      const removed = await request.delete(`/api/agents/${agentId}`);
      if (removed.status() === 401) return;
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
      agentId = null;
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the feature failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    featureWasOn =
      (await features.json()).items?.find(feature => feature.id === 'agents')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { agents: true } });
    expect(switched.ok()).toBe(true);
    const agentName = look.language === 'de' ? 'Wochenbericht' : 'Weekly report';
    const created = await page.request.post('/api/agents', {
      data: {
        name: agentName,
        goal:
          look.language === 'de'
            ? 'Fasse jeden Freitag meine Woche zusammen.'
            : 'Summarise my week every Friday.'
      }
    });
    expect(created.status()).toBe(201);
    agentId = (await created.json()).id;

    // 1 · The agent's chat page, before the first message.
    await page.goto(`/agents/${agentId}/chats/new`);
    const line = page.getByTestId('agent-chat-line');
    await expect(line).toBeVisible();
    await expect(line).toContainText(t('agents.chat.runsAsYou'));
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(1, 'A chat with your agent');
    await d.point(line);
    await d.pause();
    await d.shot({
      slug: '01-agent-chat',
      title: 'The chat page of an agent',
      description:
        'The chat of the agent opens empty. The line above it names the agent, says it is a conversation and that the agent runs as you.'
    });

    // 2 · Send a message; the answer comes and the chat keeps the agent's address.
    const question = QUESTIONS[look.language];
    await d.step(2, 'Ask the agent');
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    await expect(shown(page, question)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/agents/${agentId}/chats/(?!new)[^/]+$`), {
      timeout: 30_000
    });
    const chatId = new URL(page.url()).pathname.split('/').pop();
    const answer = shown(page, `E2E reply to: ${question}`);
    await expect(answer).toBeVisible({ timeout: 30_000 });
    await d.point(answer);
    await d.pause();
    await d.shot({
      slug: '02-agent-answer',
      title: 'The agent answers',
      description:
        "The question and the agent's answer. The address of the page is now the stored chat under the agent: /agents/{agent}/chats/{chat}."
    });

    // 3 · The agent's name, in the header and in the line, opens the agent's page.
    const agentUrl = new RegExp(`/agents/${agentId}$`);
    await d.step(3, 'Open the agent from its name');
    await d.click(page.getByTestId('chat-header-agent'));
    await expect(page).toHaveURL(agentUrl);
    await page.goBack();
    await d.click(line.getByRole('link'));
    await expect(page).toHaveURL(agentUrl);
    await expect(page.getByRole('tab').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-agent-page',
      title: 'The page of the agent',
      description:
        "A click on the agent's name in the chat opens the agent: its goal, its chats, its memory and its settings."
    });

    // 4 · The list of all chats names the agent.
    await d.step(4, 'Find the chat under All chats');
    await page.goto('/chats');
    const row = page.locator(`main a[href$="/agents/${agentId}/chats/${chatId}"]`);
    await expect(row).toContainText(agentName);
    await expect(row).not.toContainText(agentId);
    await d.point(row);
    await d.pause();
    await d.shot({
      slug: '04-all-chats',
      title: 'All chats',
      description: "The chat is labelled with the agent's name and shows the agent's icon."
    });
  }
});
