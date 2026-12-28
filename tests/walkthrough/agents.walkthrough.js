// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The Agents pages: the list in the sidebar, the form for a new agent, the
 * page of an agent with its tabs, a task handed to it from that page, and its
 * memory. The journey switches the preview feature `agents` on; the cleanup
 * deletes the agents it created and switches the feature back.
 */

const TEXTS = {
  en: {
    name: 'Weekly report',
    goal: 'Summarise my week every Friday: what got done, what is open, what is next.',
    description: 'My Friday report for the team',
    task: "Write this week's report",
    memory: 'The report goes to Grace. Keep it under one page.'
  },
  de: {
    name: 'Wochenbericht',
    goal: 'Fasse jeden Freitag meine Woche zusammen: was erledigt ist, was offen ist, was als Nächstes kommt.',
    description: 'Mein Freitagsbericht für das Team',
    task: 'Schreibe den Bericht dieser Woche',
    memory: 'Der Bericht geht an Grace. Höchstens eine Seite.'
  }
};

const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();

const created = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agents',
  title: 'Create an agent and give it a task',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    while (created.length > 0) {
      const removed = await request.delete(`/api/agents/${created.pop()}`);
      if (removed.status() === 401) return;
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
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
    const phone = look.id === 'phone';
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    featureWasOn =
      (await features.json()).items?.find(feature => feature.id === 'agents')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { agents: true } });
    expect(switched.ok()).toBe(true);
    const existing = await page.request.get('/api/agents');
    expect(existing.ok()).toBe(true);
    const hadAgents = (await existing.json()).items.length > 0;

    // 1 · Agents & workflows in the sidebar opens the list.
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: t('chat.inputLabel') })).toBeEditable();
    if (phone) {
      // On a phone the sidebar is a drawer behind the menu button.
      await d.click(page.getByRole('button', { name: t('sidebar.openMenu') }));
      await expect(page.getByRole('dialog', { name: t('sidebar.navigation') })).toBeVisible();
    }
    const entry = page.getByTestId('sidebar-work').filter({ visible: true });
    await expect(entry).toBeVisible();
    await d.step(1, 'Agents & workflows in the sidebar');
    await d.click(entry);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const onlyAgents = page.getByTestId('show-agents');
    if (await onlyAgents.isVisible()) await d.click(onlyAgents);
    if (!hadAgents) {
      await expect(page.getByRole('heading', { name: t('agents.list.emptyTitle') })).toBeVisible();
    }
    await d.pause();
    await d.shot({
      slug: '01-agents-list-empty',
      title: 'The list of agents',
      description:
        'One entry in the sidebar opens the list of agents and workflows; the filter shows only the agents. Without one yet, it explains what an agent is for.'
    });

    // 2 · The form: name and goal are required; it says the agent runs as you.
    await d.step(2, 'Create an agent');
    const menu = page.getByTestId('new-agent-or-workflow');
    if (await menu.isVisible()) {
      await d.click(menu);
      await d.click(page.getByRole('menuitem', { name: t('agents.list.new') }));
    } else {
      await d.click(page.getByRole('link', { name: t('agents.list.new') }));
    }
    await expect(page.getByRole('heading', { name: t('agents.editor.newTitle') })).toBeVisible();
    await d.type(
      page.getByRole('textbox', { name: new RegExp(`^${t('agents.editor.name')}`) }),
      text.name
    );
    await d.type(
      page.getByRole('textbox', { name: new RegExp(`^${t('agents.editor.goal')}`) }),
      text.goal
    );
    await d.type(
      page.getByRole('textbox', { name: new RegExp(`^${t('agents.editor.description')}`) }),
      text.description
    );
    await d.point(shown(page, t('agents.editor.runsAs')));
    await d.pause();
    await d.shot({
      slug: '02-agent-form',
      title: 'The form of a new agent',
      description:
        'Name and goal are required. The line under the heading says that the agent runs as you, with your connections.'
    });

    // What the agent can use: web search, files, projects, skills and connected systems.
    const tools = page.getByRole('region', { name: t('agents.editor.tools.title') });
    await tools.scrollIntoViewIfNeeded();
    await d.point(tools);
    await d.pause();
    await d.shot({
      slug: '02-agent-tools',
      title: 'What the agent can use',
      description:
        'Under What it can use you switch on web search, files, projects, skills and connected systems. For a connected system you pick the actions the agent may call.'
    });

    // 3 · The page of the agent.
    await d.step(3, "The agent's page");
    await d.click(page.getByRole('button', { name: t('agents.editor.create') }));
    await expect(page.getByRole('heading', { name: text.name, level: 1 })).toBeVisible();
    const agentId = new URL(page.url()).pathname.split('/')[2];
    created.push(agentId);
    await expect(page.getByRole('tab', { name: t('agents.page.tabs.chats') })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await d.pause();
    await d.shot({
      slug: '03-agent-page',
      title: 'The page of an agent',
      description:
        'The name, the goal and "Runs as you", a box to give the agent a task, and the tabs Chats, Scheduled and Memory.'
    });

    // 4 · A task from the page opens a chat with the agent and sends it.
    await d.step(4, 'Give the agent a task');
    await d.type(page.getByLabel(t('agents.page.taskLabel')), text.task);
    await d.click(page.getByRole('button', { name: t('agents.page.start') }));
    const answer = shown(page, `E2E reply to: ${text.task}`);
    await expect(answer).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(new RegExp(`/agents/${agentId}/chats/(?!new)[^/?]+$`), {
      timeout: 30_000
    });
    await expect(page.getByTestId('agent-chat-line')).toBeVisible();
    await d.point(answer);
    await d.pause();
    await d.shot({
      slug: '04-agent-chat',
      title: 'The task in a chat with the agent',
      description:
        'The task is sent in a new chat with the agent, which keeps its address under the agent. The line above the chat says it runs as you.'
    });

    // 5 · The chat is listed on the agent's Chats tab.
    await d.step(5, "The agent's chats");
    await page.goto(`/agents/${agentId}`);
    await expect(page.getByRole('tab', { name: t('agents.page.tabs.chats') })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    const chatLink = page.getByRole('tabpanel').getByRole('link').first();
    await expect(chatLink).toBeVisible();
    await d.point(chatLink);
    await d.pause();
    await d.shot({
      slug: '05-agent-chats',
      title: 'The chats of an agent',
      description:
        'The Chats tab opens first. It lists every chat with the agent, last activity first, with what each one ended with.'
    });

    // 6 · The memory: what every chat starts from.
    await d.step(6, "The agent's memory");
    await d.click(page.getByRole('tab', { name: t('agents.page.tabs.memory') }));
    const memory = page.getByRole('textbox', { name: t('agents.memory.label') });
    await expect(memory).toBeEditable();
    await d.type(memory, text.memory);
    await d.click(page.getByRole('button', { name: t('agents.memory.save') }));
    await expect(page.getByText(t('agents.memory.updated', { when: '' }).trim())).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '06-agent-memory',
      title: 'The memory of an agent',
      description:
        'Every chat with the agent starts from its memory. You read and change it on the Memory tab.'
    });

    // 7 · Back on the list, the card says when the agent last worked.
    await d.step(7, 'Your agents');
    await page.goto('/agents');
    const card = page
      .getByTestId('workflows-group-yours')
      .getByRole('listitem')
      .filter({ hasText: text.name });
    await expect(card).toContainText(t('agents.runsAsYou'));
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '07-agents-list',
      title: 'The list of your agents',
      description: 'Each card shows the goal, that the agent runs as you, and when it last worked.'
    });
  }
});
