// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin names tools by pattern (#3195): every delete tool on every MCP
 * server never runs, everything on the HR server is always asked for. The
 * tester shows which rule matches a tool id. Then the admin adds a hook that
 * sends the HR server's calls to the company policy service before they run.
 *
 * Cleanup removes the rules and hooks again through the API.
 */

defineWalkthrough({
  name: 'tool-rules-and-hooks',
  title: 'Admins decide for many tools at once and ask their own policy service',
  looks: ['de', 'dark'],
  cleanup: async ({ request }) => {
    const off = await request.patch('/api/admin/configs/platform', {
      data: { toolApproval: { rules: null, hooks: null } }
    });
    if (!off.ok()) throw new Error(`Removing the tool rules failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // 1 · The rules: never run delete tools, always ask on the HR server.
    await page.goto('/admin/security#toolApproval');
    const card = page.getByTestId('tool-rules-config');
    await expect(card).toBeVisible();
    await card.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.step(1, 'Never run delete tools on any MCP server, always ask on the HR server');
    await d.type(card.getByLabel(t('admin.toolRules.deny')), 'mcp:*:delete_*');
    await d.type(card.getByLabel(t('admin.toolRules.ask')), 'mcp:hr-server:*');
    await d.pause();
    await d.shot({
      slug: '01-rules',
      title: 'Rules by pattern',
      description:
        'Three lists of patterns: never run, always ask and run without asking. Never run wins.'
    });

    // 2 · The tester: which rule matches this tool?
    await d.step(2, 'Check which rule matches a tool');
    const tester = card.getByLabel(t('admin.toolRules.tester'));
    await d.type(tester, 'mcp:hr-server:delete_file');
    await expect(card.getByText(/mcp:\*:delete_\*/).last()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-tester',
      title: 'The tester',
      description:
        'The delete tool of the HR server matches the never-run rule, which wins over always ask.'
    });

    // 3 · A hook that asks the policy service before an HR server tool runs.
    await d.step(3, 'Send the HR server’s calls to the policy service before they run');
    await d.click(card.getByRole('button', { name: t('admin.toolRules.hookAdd') }));
    const hook = card.getByTestId('tool-hook').last();
    await hook.getByLabel(t('admin.toolRules.hookId')).fill('policy');
    await hook.getByLabel(t('admin.toolRules.hookMatch')).fill('mcp:hr-server:*');
    await d.type(
      hook.getByLabel(t('admin.toolRules.hookUrl')),
      'https://policy.example.com/ihub/tool-hook'
    );
    await hook.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-hook',
      title: 'A hook before the tool runs',
      description:
        'The hook sends matching calls to the policy service, which answers allow, deny or ask. If it fails, the call is refused.'
    });

    // 4 · Save with the page's save bar.
    await d.step(4, 'Save');
    const bar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });
    const buttons = bar.getByRole('button');
    await d.click(buttons.last());
    await expect(bar).toBeHidden();
    const saved = await page.request.get('/api/admin/configs/platform');
    const body = await saved.json();
    expect(body.toolApproval.rules.deny).toEqual(['mcp:*:delete_*']);
    expect(body.toolApproval.hooks[0].id).toBe('policy');
  }
});
