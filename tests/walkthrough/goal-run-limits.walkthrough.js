// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Platform → Limits & retention → Runs: a chat that works until its
 * goal is met has limits of its own (`runs.autonomous`), larger than those of
 * an answer a person waits for. The journey only opens the editor and saves
 * nothing.
 */

defineWalkthrough({
  name: 'goal-run-limits',
  title: 'Limits of agents that work until done',
  looks: ['de'],
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    await page.goto('/admin/limits');
    await expect(page.getByTestId('limits-card-runs')).toBeVisible();
    await d.step(1, 'Agents working until done have limits of their own');
    await d.click(page.getByTestId('limits-edit-runs'));
    const drawer = page.getByTestId('limits-drawer');
    await expect(drawer).toBeVisible();
    const heading = drawer.getByText(t('admin.limits.blocks.autonomous'), { exact: true });
    await expect(heading).toBeVisible();
    const tokens = drawer
      .getByText(t('admin.limits.fields.autonomousMaxTokensPerRun'), { exact: false })
      .first();
    // The whole block in view: its heading down to its last field.
    await tokens.scrollIntoViewIfNeeded();
    await drawer.locator('input').last().scrollIntoViewIfNeeded();
    await expect(heading).toBeInViewport();
    await d.pause();
    await d.shot({
      slug: '01-goal-run-limits',
      title: 'Runs editor',
      description:
        'Agents working until done: time limit of a goal (240 minutes), tool rounds per goal (1000), tokens per goal (2,000,000) and new runs per goal (3), each with its range.'
    });
  }
});
