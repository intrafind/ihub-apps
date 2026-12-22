// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An agent answers from an earlier chat: the answer cites that chat, and a
 * click opens it. The agent's form has a switch that keeps it from searching
 * its earlier chats. The stand-in model plays the agent
 * (`tests/config/e2e-scripts.mjs`, script `agent-earlier-chat`). The journey
 * switches `agents` on and creates an agent; the cleanup undoes both.
 */

const TEXTS = {
  en: {
    name: 'Account assistant',
    goal: 'Keep track of my customers.',
    fact: 'The Contoso budget is 40,000 euros.',
    task: 'What is the budget for Contoso?'
  },
  de: {
    name: 'Kundenassistent',
    goal: 'Behalte meine Kunden im Blick.',
    fact: 'Das Contoso budget beträgt 40.000 Euro.',
    task: 'Wie hoch ist das Budget für Contoso?'
  }
};

const created = [];
const restore = {};

defineWalkthrough({
  name: 'agent-earlier-chats',
  title: 'Open the earlier chat an agent answered from',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    while (created.length > 0) {
      const removed = await request.delete(`/api/agents/${created.pop()}`);
      if (removed.status() === 401) return;
    }
    if (restore.agents === false) {
      const restored = await request.put('/api/admin/features', { data: { agents: false } });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the features failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const text = TEXTS[look.language];
    const visible = locator => locator.filter({ visible: true });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    const send = visible(page.getByRole('button', { name: t('chat.send') }));
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    const list = (await features.json()).items || [];
    restore.agents = list.find(feature => feature.id === 'agents')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { agents: true } });
    expect(switched.ok()).toBe(true);
    const made = await page.request.post('/api/agents', {
      data: { name: text.name, goal: text.goal }
    });
    expect(made.status(), await made.text()).toBe(201);
    const agent = await made.json();
    created.push(agent.id);

    // The earlier chat, with the fact the agent finds later.
    await page.goto(`/agents/${agent.id}/chats/new`);
    await expect(input).toBeEditable();
    await input.fill(text.fact);
    await send.click();
    await expect(visible(page.getByText(`E2E reply to: ${text.fact}`)).first()).toBeVisible({
      timeout: 60_000
    });
    await expect(page).toHaveURL(new RegExp(`/agents/${agent.id}/chats/(?!new)[^/]+$`));
    const earlierUrl = page.url();

    // 1 · A new chat: the answer cites the earlier one.
    await d.step(1, 'The answer names the chat it comes from');
    await page.goto(`/agents/${agent.id}/chats/new`);
    await expect(input).toBeEditable();
    await d.type(input, `${text.task} e2e-script:agent-earlier-chat`);
    await d.click(send);
    const cited = visible(
      page
        .getByRole('list', { name: t('sources.cited') })
        .locator(`a[href$="${new URL(earlierUrl).pathname}"]`)
    );
    await expect(cited).toBeVisible({ timeout: 60_000 });
    const toggle = visible(
      page
        .locator('button[aria-expanded]')
        .filter({ hasText: t('chatMessage.answerBasis.kind.chats') })
    ).first();
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await d.click(toggle);
    await expect(
      visible(page.getByText(t('toolActivity.origin.chats.rowOpened'))).first()
    ).toBeVisible();
    await d.point(cited);
    await d.pause();
    await d.shot({
      slug: '01-answer-cites-chat',
      title: 'The answer links the earlier chat',
      description:
        'The answer cites the chat it comes from: a number in the text, the chat under "Cited in this answer", and "Earlier chats" as what the answer is based on.'
    });

    // 2 · A click opens that chat.
    await d.step(2, 'Open the earlier chat');
    await d.click(cited);
    await expect(page).toHaveURL(earlierUrl);
    await expect(visible(page.getByText(text.fact)).first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-earlier-chat',
      title: 'The earlier chat',
      description: 'A click on the title opens the chat the answer was based on.'
    });

    // 3 · The switch in the agent's form.
    await d.step(3, 'Switch the search in earlier chats off');
    await page.goto(`/agents/${agent.id}/edit`);
    const earlier = page.getByRole('switch', { name: t('agents.editor.tools.earlierChats') });
    await expect(earlier).toBeChecked();
    await d.click(earlier);
    await expect(earlier).not.toBeChecked();
    await d.point(earlier);
    await d.pause();
    await d.shot({
      slug: '03-switch',
      title: 'The switch in the agent form',
      description:
        '"What it can use" has the switch "Earlier chats". It is on by default; when it is off, the agent cannot search or read its earlier chats.'
    });
  }
});
