// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An interactive view (an MCP App) saves what it made as a file of the chat:
 * the view's **Export** asks the host to keep a draw.io file
 * (`ui/download-file`), the user confirms below the view, and the file is a
 * file of the answer, open in the workspace pane.
 *
 * The view is the MCP App stub of the walkthrough stack
 * (`tests/config/e2e-mcp-app-stub.mjs`, installed as `e2e-diagrams`); the model
 * stub calls its tool for the `e2e-tool:` marker in the question. The journey
 * creates the app that offers it and removes it, and its chats, afterwards.
 */

const APP_ID = 'wt-diagrams';
const TOOL_ID = 'e2e-diagrams__draw_flow';
const QUESTIONS = {
  en: `Draw our order flow e2e-tool:${TOOL_ID}`,
  de: `Zeichne unseren Bestellablauf e2e-tool:${TOOL_ID}`
};

const APP = {
  id: APP_ID,
  order: 1,
  name: { en: 'Diagrams', de: 'Diagramme' },
  description: {
    en: 'Draws flow diagrams in an interactive view.',
    de: 'Zeichnet Flussdiagramme in einer interaktiven Ansicht.'
  },
  color: '#F08705',
  icon: 'squares-2x2',
  system: { en: 'You draw diagrams.', de: 'Du zeichnest Diagramme.' },
  preferredModel: 'e2e-stub-tools',
  integrations: { 'e2e-diagrams': {} },
  sendChatHistory: true,
  enabled: true
};

async function removeAppAndChats(request) {
  const listed = await request.get('/api/chats');
  if (listed.ok()) {
    for (const chat of (await listed.json()).items) {
      await request.delete(`/api/chats/${chat.id}`);
    }
  }
  const deleted = await request.delete(`/api/admin/apps/${APP_ID}`);
  if (!deleted.ok() && deleted.status() !== 404) {
    throw new Error(`Deleting the app failed: HTTP ${deleted.status()}`);
  }
}

defineWalkthrough({
  name: 'mcp-app-save-file',
  title: 'Save a file from an interactive view to the chat',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => removeAppAndChats(request),
  journey: async ({ page, d, look, t }) => {
    // Seed: the app that offers the MCP App stub.
    await removeAppAndChats(page.request);
    const created = await page.request.post('/api/admin/apps', { data: APP });
    expect(created.status()).toBe(201);

    // 1 · Ask the app for a diagram: the view appears in the answer.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const saved = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(saved && JSON.parse(saved).selectedModel);
    }, APP_ID);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(1, 'Ask for a diagram');
    await d.type(input, QUESTIONS[look.language]);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));

    // The view as shown (the chat also keeps a copy of the answer for screen readers).
    const frame = page.locator('iframe[src*="mcp-apps/sandbox"]').filter({ visible: true }).first();
    await expect(frame).toBeVisible({ timeout: 30_000 });
    const view = frame.contentFrame().frameLocator('iframe');
    const exportButton = view.getByRole('button', { name: 'Export .drawio' });
    await expect(view.getByText('Delivered')).toBeVisible({ timeout: 30_000 });
    await expect(exportButton).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-view',
      title: 'The interactive view in the answer',
      description:
        'The answer shows the diagram view of the MCP App, with its own Export button: iHub now offers views the "save a file" capability.'
    });

    // 2 · The view's Export asks the chat to keep the file.
    await d.step(2, 'Export from the view');
    await d.click(exportButton);
    const save = page.getByRole('button', { name: t('mcpApps.saveFiles.save') });
    await expect(save).toBeVisible();
    await expect(page.getByText('order-flow.drawio')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-confirm',
      title: 'Confirm the file',
      description:
        'Below the view the chat asks before it keeps anything: the file name and size, "Save to chat" and "Cancel".'
    });

    // 3 · Save it: it is a file of the answer.
    await d.step(3, 'Save it to the chat');
    await d.click(save);
    const saved = page.getByRole('button', { name: /order-flow\.drawio/ });
    await expect(saved).toBeVisible();
    await expect(view.getByText('Saved', { exact: true })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-saved',
      title: 'Saved to the chat',
      description:
        'The confirmation is gone; "Saved to this chat" lists the file under the view, and the view was told it was saved.'
    });

    // 4 · Open it in the workspace pane.
    await d.step(4, 'Open the saved file');
    await d.click(saved);
    // The pane shows the file's content: the draw.io XML the view handed over.
    await expect(page.getByText('<mxfile><diagram name="Order flow"').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-open',
      title: 'The file in the workspace pane',
      description:
        'The draw.io file opens next to the chat, where it can be downloaded or used in another app like any file the chat produced.'
    });
  }
});
