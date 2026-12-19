// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Edit in draw.io: a `.drawio` file of a chat opens in the draw.io editor, and
 * Save & Exit keeps the edit as a new file next to the original
 * (`order-flow v2.drawio`). The admin sets the editor under Admin → Artifacts.
 *
 * The walkthrough stack has no internet, so the editor is a stub served by the
 * browser itself (`page.route`) at a made-up address. It speaks draw.io's embed
 * protocol: it posts `init`, shows the diagram it is sent (`load`), and its
 * Save & Exit posts `save` with a changed diagram. The diagram file comes from
 * the MCP App stub's Export, as in `mcp-app-save-file`. The journey creates the
 * app and removes it, its chats and the editor setting afterwards.
 */

const APP_ID = 'wt-diagrams-edit';
const TOOL_ID = 'e2e-diagrams__draw_flow';
const EDITOR = 'https://drawio.example.internal/';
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

/**
 * A stand-in for the draw.io editor in embed mode with the JSON protocol: the
 * parts of https://www.drawio.com/doc/faq/embed-mode iHub relies on.
 */
const EDITOR_STUB = `<!doctype html>
<html><head><meta charset="utf-8"><title>draw.io</title>
<style>
  body { margin: 0; font: 14px system-ui, sans-serif; background: #f5f5f5; color: #222; }
  header { display: flex; gap: 8px; align-items: center; padding: 8px 12px; background: #fff; border-bottom: 1px solid #ddd; }
  header strong { flex: 1; }
  button { font: inherit; padding: 6px 12px; border-radius: 4px; border: 1px solid #999; background: #fff; }
  button.primary { background: #f08705; border-color: #f08705; color: #fff; }
  main { display: flex; gap: 16px; padding: 24px; }
  .shape { padding: 16px 24px; border: 2px solid #6c8ebf; background: #dae8fc; border-radius: 6px; }
  .shape.new { border-color: #82b366; background: #d5e8d4; }
</style></head>
<body>
<header><strong id="title">draw.io</strong>
  <button id="exit">Exit</button><button id="save" class="primary">Save &amp; Exit</button></header>
<main id="canvas"><div class="shape">Order received</div><div class="shape">Payment</div><div class="shape">Shipped</div></main>
<script>
  let xml = '';
  const send = message => parent.postMessage(JSON.stringify(message), '*');
  window.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.action === 'load') {
      xml = message.xml;
      document.getElementById('title').textContent = message.title;
      const added = document.createElement('div');
      added.className = 'shape new';
      added.textContent = 'Invoice sent';
      document.getElementById('canvas').appendChild(added);
    }
  });
  document.getElementById('save').onclick = () =>
    send({ event: 'save', exit: true, xml: xml.replace('</diagram>', '<!-- Invoice sent --></diagram>') });
  document.getElementById('exit').onclick = () => send({ event: 'exit', modified: true });
  send({ event: 'init' });
</script></body></html>`;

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

async function setEditor(request, url) {
  const response = await request.put('/api/admin/artifacts/config', {
    data: { diagramEditor: { enabled: true, url } }
  });
  if (!response.ok()) throw new Error(`Setting the editor failed: HTTP ${response.status()}`);
}

defineWalkthrough({
  name: 'drawio-edit',
  title: 'Edit a draw.io diagram from the chat',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    await removeAppAndChats(request);
    await setEditor(request, 'https://embed.diagrams.net/');
  },
  journey: async ({ page, d, look, t }) => {
    await removeAppAndChats(page.request);
    const created = await page.request.post('/api/admin/apps', { data: APP });
    expect(created.status()).toBe(201);
    await page.route(`${EDITOR}**`, route =>
      route.fulfill({ status: 200, contentType: 'text/html', body: EDITOR_STUB })
    );

    // 1 · The admin sets the editor: Admin → Artifacts → draw.io editor.
    await page.goto('/admin/artifacts');
    const urlField = page.getByLabel(t('admin.artifacts.drawio.url'));
    await expect(urlField).toBeVisible({ timeout: 20_000 });
    await urlField.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'Admin: the draw.io editor');
    await urlField.fill('');
    await d.type(urlField, EDITOR);
    await d.pause();
    await d.shot({
      slug: '01-admin-editor',
      title: 'The draw.io editor under Admin → Artifacts',
      description:
        'A new "draw.io editor" section: the switch for Edit in draw.io and the editor address, here an own draw.io server instead of the public embed.diagrams.net.'
    });
    // Saved through the API, so the journey does not depend on the save bar's position.
    await setEditor(page.request, EDITOR);

    // 2 · A diagram file in the chat: the view's Export, saved to the chat.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const saved = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(saved && JSON.parse(saved).selectedModel);
    }, APP_ID);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(2, 'A diagram saved to the chat');
    await d.type(input, QUESTIONS[look.language]);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const frame = page.locator('iframe[src*="mcp-apps/sandbox"]').filter({ visible: true }).first();
    await expect(frame).toBeVisible({ timeout: 30_000 });
    const view = frame.contentFrame().frameLocator('iframe');
    await expect(view.getByText('Delivered')).toBeVisible({ timeout: 30_000 });
    await d.click(view.getByRole('button', { name: 'Export .drawio' }));
    await d.click(page.getByRole('button', { name: t('mcpApps.saveFiles.save') }));
    const saved = page.getByRole('button', { name: /order-flow\.drawio/ });
    await expect(saved).toBeVisible();
    await d.click(saved);
    const edit = page.getByTestId('artifact-viewer-edit-drawio');
    await expect(edit).toBeVisible();
    await d.pause();
    await d.point(edit);
    await d.shot({
      slug: '02-edit-button',
      title: 'Edit in draw.io on the diagram file',
      description:
        'The .drawio file the view saved, open next to the chat. Its header has the new "Edit in draw.io" button.'
    });

    // 3 · The editor opens the diagram.
    await d.step(3, 'Open the diagram in draw.io');
    await d.click(edit);
    const dialog = page.getByRole('dialog');
    const editor = dialog.locator('iframe').contentFrame();
    await expect(editor.getByText('Invoice sent')).toBeVisible({ timeout: 15_000 });
    await expect(editor.getByText('order-flow.drawio')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-editor',
      title: 'The diagram in the draw.io editor',
      description:
        "The editor at the admin's address opens in a dialog with the diagram loaded (a stand-in editor here). The header says that Save & Exit keeps the changes as a new file next to the original."
    });

    // 4 · Save & Exit: a new version next to the original.
    await d.step(4, 'Save & Exit');
    await d.click(editor.getByRole('button', { name: 'Save & Exit' }));
    await expect(dialog).toBeHidden();
    await expect(page.getByText('<!-- Invoice sent -->', { exact: false }).first()).toBeAttached();
    // The chat's files: the new version right after the original.
    await d.click(page.getByTestId('pane-back'));
    await expect(page.getByText('order-flow v2.drawio').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-new-version',
      title: 'Saved as order-flow v2.drawio',
      description:
        'The dialog closes and the edit is a new file, "order-flow v2.drawio", listed in the chat\'s files next to the original order-flow.drawio, which stays as it was.'
    });
  }
});
