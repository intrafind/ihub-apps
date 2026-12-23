// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A Word file of a chat, shown as PDF: the admin installs the "PDF conversion"
 * integration, then an uploaded report opens with its layout next
 * to the chat instead of as plain text.
 *
 * The conversion service is a stub in this process. It answers every request
 * with `fixtures/office-move.pdf`, which LibreOffice made of
 * `fixtures/office-move.docx`.
 */

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const DOCX = path.join(FIXTURES, 'office-move.docx');
const PDF = readFileSync(path.join(FIXTURES, 'office-move.pdf'));
const INSTALLED = '/api/admin/integrations/installed';

const HOST = '127.0.0.1';

let service = null;

async function startService() {
  service = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end(PDF);
    });
  });
  await new Promise(resolve => service.listen(0, HOST, resolve));
  return `http://${HOST}:${service.address().port}/access-api`;
}

/** A loopback service needs its host on the list of allowed hosts. */
async function setAllowedHosts(request, change) {
  const read = await request.get('/api/admin/ssrf/config');
  // Not signed in: the play stopped before the sign-in, so it changed nothing.
  if (read.status() === 401) return;
  const { allowedHosts = [] } = await read.json();
  const saved = await request.put('/api/admin/ssrf/config', {
    data: { allowedHosts: change(allowedHosts) }
  });
  if (!saved.ok()) throw new Error(`Saving the allowed hosts failed: HTTP ${saved.status()}`);
}

async function uninstall(request) {
  const response = await request.delete(`${INSTALLED}/pdf-conversion`);
  if (!response.ok() && response.status() !== 404) {
    throw new Error(`Uninstalling the PDF conversion failed: HTTP ${response.status()}`);
  }
}

async function deleteChats(request) {
  const listed = await request.get('/api/chats');
  if (!listed.ok()) return;
  for (const chat of (await listed.json()).items) await request.delete(`/api/chats/${chat.id}`);
}

defineWalkthrough({
  name: 'office-pdf-preview',
  title: 'Word files of a chat, shown as PDF',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await uninstall(request);
    await setAllowedHosts(request, hosts => hosts.filter(host => host !== HOST));
    await deleteChats(request);
    service?.closeAllConnections();
    service?.close();
    service = null;
  },
  journey: async ({ page, d, look, t }) => {
    const visible = locator => locator.filter({ visible: true }).first();
    const serviceUrl = await startService();
    await uninstall(page.request);
    await setAllowedHosts(page.request, hosts => [...new Set([...hosts, HOST])]);
    const response = await page.request.post(INSTALLED, {
      data: {
        id: 'pdf-conversion',
        definition: 'com.intrafind/pdf-conversion',
        enabled: true,
        values: { serviceUrl }
      }
    });
    expect(response.ok(), `install the PDF conversion: HTTP ${response.status()}`).toBe(true);

    // 1 · The admin sees the installed service and tests it.
    await d.step(1, 'Connect the conversion service');
    await page.goto('/admin/integrations');
    const group = page.getByText(t('admin.integrations.groups.pdfConversion.title')).first();
    await expect(group).toBeVisible({ timeout: 20_000 });
    await group.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '01-integration',
      title: 'The PDF conversion service under Integrations',
      description: 'The installed service has its own group and shows its address.'
    });

    // 2 · A user asks about a Word file.
    await d.step(2, 'Ask about a Word file');
    await page.goto('/apps/file-analysis');
    await page.waitForLoadState('networkidle');
    await page.locator('input[type=file]').first().setInputFiles(DOCX);
    await expect(visible(page.getByText('office-move.docx'))).toBeVisible();
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await d.type(
      input,
      look.language === 'de' ? 'Was ist noch offen?' : 'Which decisions are open?'
    );
    const send = visible(page.getByRole('button', { name: t('common.send'), exact: true }));
    await expect(send).toBeEnabled({ timeout: 15_000 });
    await d.click(send);
    await expect(visible(page.getByText(/\(turn 1\)/))).toBeVisible({ timeout: 30_000 });
    await d.pause();

    // 3 · The file opens with its layout.
    await d.step(3, 'Open the file: it has its layout');
    await d.click(visible(page.getByTestId('message-attachment')));
    await expect(page.locator('.ihub-pdf-page canvas').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.ihub-pdf-text-layer').first()).toContainText('Office Move 2027');
    await d.pause();
    await d.shot({
      slug: '02-word-file-as-pdf',
      title: 'The Word file as PDF',
      description:
        'The uploaded report shows its heading, table and list as in Word, fitted to the pane.'
    });
  }
});
