// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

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
 * `tests/unit/client/guardrail-notice.test.jsx`).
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
  looks: ['de'],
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
  }
});
