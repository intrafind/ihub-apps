// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An administrator pauses one agent with a reason, the people who use it read
 * why and cannot send anything, and the administrator resumes it. The cleanup
 * deletes the agent and restores the feature `agents`.
 */

const TEXTS = {
  en: {
    name: 'Offer assistant',
    goal: 'Answer questions about our current offers.',
    reason: 'It quotes the prices of last year. We are correcting its sources.'
  },
  de: {
    name: 'Angebotsassistent',
    goal: 'Beantworte Fragen zu unseren aktuellen Angeboten.',
    reason: 'Er nennt die Preise vom letzten Jahr. Wir korrigieren seine Quellen.'
  }
};

const made = [];
let featureWasOn = false;

defineWalkthrough({
  name: 'agent-pause',
  title: 'Pause one agent',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    while (made.length > 0) {
      const removed = await request.delete(`/api/admin/agents/${made.at(-1)}`);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the agent failed: HTTP ${removed.status()}`);
      }
      made.pop();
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
    const { request } = page;
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await (await request.get('/api/admin/features')).json();
    featureWasOn = features.items?.find(feature => feature.id === 'agents')?.enabled === true;
    expect((await request.put('/api/admin/features', { data: { agents: true } })).ok()).toBe(true);
    const created = await request.post('/api/admin/agents', {
      data: { name: text.name, goal: text.goal, access: { groups: ['admins'] } }
    });
    expect(created.status(), await created.text()).toBe(201);
    const { id } = await created.json();
    made.push(id);

    // 1 · A reason is needed.
    await page.goto('/admin/agents?tab=provided');
    const row = page.getByTestId('provided-agent-row').filter({ hasText: text.name });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await d.step(1, 'Open Admin → Agents and pause the agent');
    await d.click(
      row.getByRole('button', { name: t('admin.agents.pause.named', { name: text.name }) })
    );
    const dialog = page.getByTestId('pause-agent-dialog');
    await d.type(dialog.getByRole('textbox'), text.reason);
    await d.pause();
    await d.shot({
      slug: '01-pause-dialog',
      title: 'Pause with a reason',
      description: 'The reason is required: everyone who uses the agent reads it.'
    });

    // 2 · The list says that it is paused.
    await d.click(dialog.getByRole('button', { name: t('admin.agents.pause.confirm') }));
    await expect(row.getByTestId('agent-pause-reason')).toContainText(text.reason);
    await d.step(2, 'The list shows who paused it and why');
    await d.pause();
    await d.shot({
      slug: '02-paused-in-the-list',
      title: 'Paused',
      description: 'The list marks the agent as paused, with who paused it, since when and why.'
    });

    // 3 · The agent's page.
    await page.goto(`/agents/${id}`);
    await expect(page.getByTestId('agent-paused')).toContainText(text.reason, { timeout: 20_000 });
    await d.step(3, "People read the reason on the agent's page");
    await d.pause();
    await d.shot({
      slug: '03-agent-page',
      title: 'What people see',
      description: 'The page of the agent says that it is paused and why. New chat is off.'
    });

    // 4 · A chat takes no message.
    await page.goto(`/agents/${id}/chats/new`);
    // The composer is rendered per layout; only one of them shows.
    await expect(page.getByTestId('agent-paused').filter({ visible: true })).toHaveCount(1, {
      timeout: 20_000
    });
    await expect(page.locator('textarea').filter({ visible: true })).toBeDisabled();
    await d.step(4, 'A chat with it takes no message');
    await d.pause();
    await d.shot({
      slug: '04-chat',
      title: 'The chat takes no message',
      description: 'The notice stands above the message field, which is off.'
    });

    // 5 · Resume.
    await page.goto('/admin/agents?tab=provided');
    await d.click(
      row.getByRole('button', { name: t('admin.agents.resume.named', { name: text.name }) })
    );
    await d.click(
      page.getByRole('alertdialog').getByRole('button', { name: t('admin.agents.resume.confirm') })
    );
    await expect(row.getByTestId('agent-pause-reason')).toHaveCount(0);
    await d.step(5, 'Resume it, and people can chat with it again');
    await d.pause();
    await page.goto(`/agents/${id}`);
    await expect(page.getByRole('heading', { level: 1, name: text.name })).toBeVisible({
      timeout: 20_000
    });
    await expect(page.getByTestId('agent-paused')).toHaveCount(0);
    await d.shot({
      slug: '05-resumed',
      title: 'Resumed',
      description: 'The notice is gone and the agent takes tasks again.'
    });
  }
});
