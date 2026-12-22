// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/** The walkthrough server's contents (`tests/config/playwright.walkthrough.config.js`). */
const CONTENTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../contents-e2e-walkthrough'
);

/**
 * Tool guardrails (#4434, slice 2): a guardrail also checks what tools
 * receive and what they return. On its edit page the admin ticks the tool
 * stages, names the tools with the patterns of the tool rules, tests a tool
 * id, and, for a guardrail that masks, names the tools outside iHub that still
 * get the real values.
 *
 * The guardrail is created through the admin API. The stub model of the test
 * stack calls no tools, so the chat side is covered by the tests
 * (`server/tests/loop/toolGuardrailsLoop.test.js`,
 * `tests/unit/client/guardrail-notice.test.jsx`), and the Safety report's
 * event is written to the server's event file as a tool call would write it.
 */

const GUARDRAIL_ID = 'walkthrough-tool-calls';

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Customer data to outside tools', de: 'Kundendaten an externe Tools' },
  enabled: true,
  stages: ['toolArguments', 'toolResult'],
  detectors: [{ type: 'builtin', patterns: ['email', 'iban', 'phone'] }],
  action: 'mask',
  restoreFor: ['mcp:crm:*'],
  message: {
    en: 'Customer data goes to tools outside iHub as placeholders.',
    de: 'Kundendaten gehen als Platzhalter an Tools außerhalb von iHub.'
  },
  appliesTo: { platform: true, tools: ['mcp:**', 'a2a:**'] }
};

/** One event of the guardrail at `toolArguments`, as `guardrailEvents.js` writes it. */
async function writeToolEvent() {
  const ts = new Date().toISOString();
  const dir = path.join(CONTENTS, 'data', 'guardrail-events');
  await fs.mkdir(dir, { recursive: true });
  const event = {
    v: 1,
    ts,
    type: 'hit',
    rid: null,
    run: null,
    cid: null,
    uid: 'admin',
    surf: 'chat',
    app: 'chat',
    model: null,
    stage: 'toolArguments',
    tool: 'mcp:files:upload',
    parts: ['toolArguments'],
    src: 'server',
    gid: GUARDRAIL_ID,
    det: 'builtin',
    kinds: { email: 1 },
    mode: 'mask',
    act: 'mask',
    ms: 0.4
  };
  const file = path.join(dir, `${ts.slice(0, 10)}.jsonl`);
  // Once per run: every look shows the same event.
  const existing = await fs.readFile(file, 'utf8').catch(() => '');
  if (existing.includes(`"gid":"${GUARDRAIL_ID}"`)) return;
  await fs.appendFile(file, `${JSON.stringify(event)}\n`);
}

async function putGuardrail(request) {
  const existing = await request.get(`/api/admin/guardrails/${GUARDRAIL_ID}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/guardrails/${GUARDRAIL_ID}`, { data: guardrail })
    : await request.post('/api/admin/guardrails', { data: guardrail });
  if (!response.ok()) throw new Error(`Saving the guardrail failed: HTTP ${response.status()}`);
}

defineWalkthrough({
  name: 'guardrail-tool-calls',
  title: 'A guardrail checks what tools receive and return',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/admin/guardrails/${GUARDRAIL_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the guardrail failed: HTTP ${removed.status()}`);
    }
  },
  journey: async ({ page, d, t }) => {
    await putGuardrail(page.request);

    // 1 · The tool stages and the tools the guardrail checks.
    await page.goto(`/admin/guardrails/${GUARDRAIL_ID}`);
    const fields = page.getByTestId('guardrail-tool-fields');
    await expect(fields).toBeVisible();
    const section = page.getByTestId('guardrail-section-check');
    await section.scrollIntoViewIfNeeded();
    await d.step(1, 'What tools receive and return');
    await d.point(section);
    await d.shot({
      slug: '01-tool-stages',
      title: 'Tool calls',
      description:
        'The guardrail checks what tools receive and what they return, for the tools of remote MCP servers and A2A agents. It masks: tools outside iHub get placeholders, except the CRM, which the admin named under the tools that still get the real values.'
    });

    // 2 · Test a tool id against the patterns.
    const tester = fields.getByPlaceholder('mcp:crm:send_mail');
    await d.type(tester, 'mcp:files:upload');
    const result = page.getByTestId('guardrail-tools-tester-result');
    await expect(result).toHaveText(
      t('admin.guardrails.edit.toolsTesterYes', { pattern: 'mcp:**' })
    );
    await d.step(2, 'Does it check this tool?');
    await d.point(result);
    await d.pause();
    await d.shot({
      slug: '02-tool-tester',
      title: 'Test a tool id',
      description:
        'The admin types a tool id; the form says which pattern makes the guardrail check it.'
    });

    // 3 · The Safety report names the tool.
    await writeToolEvent();
    await page.goto(`/admin/usage?tab=safety&f_guardrail=${GUARDRAIL_ID}`);
    const tool = page.getByTestId('safety-event-tool').first();
    await expect(tool).toHaveText('mcp:files:upload');
    const events = page.getByTestId('safety-events');
    await events.scrollIntoViewIfNeeded();
    await d.step(3, 'Which tool it was');
    await d.point(tool);
    await d.shot({
      slug: '03-safety-tool',
      title: 'The tool in the Safety report',
      description:
        'An event at "What tools receive" names the tool the guardrail checked, here an upload to a file server outside iHub, with what it found and what it did, never the values.'
    });
  }
});
