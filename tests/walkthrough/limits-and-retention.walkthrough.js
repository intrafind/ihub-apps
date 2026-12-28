// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Platform → Limits & retention: every installation-wide limit and
 * retention period on one page, in four cards (Usage, Storage, Retention,
 * Runs). Edit opens one category; a field offers "Keep forever" or "No limit"
 * instead of a magic number. Chat History now points to the page instead of
 * holding the fields. The Runs editor holds the limits of sub-agents.
 *
 * The journey keeps chats for 30 days instead of 90; the cleanup puts the
 * built-in default back through `PATCH /api/admin/limits`.
 */

defineWalkthrough({
  name: 'limits-and-retention',
  title: 'Limits & retention: every limit on one page',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const response = await request.patch('/api/admin/limits', {
      data: { 'retention.keptChats': 90 }
    });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (response.status() === 401) return;
    if (!response.ok()) throw new Error(`Restoring the limits failed: HTTP ${response.status()}`);
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // 1 · One page, four cards.
    await page.goto('/admin/limits');
    await expect(
      page.getByRole('heading', { name: t('admin.limits.title'), level: 1 })
    ).toBeVisible();
    await expect(page.getByTestId('limits-card-retention')).toBeVisible();
    await d.step(1, 'Every limit and retention period on one page');
    await d.pause();
    await d.shot({
      slug: '01-limits-page',
      title: 'Limits & retention',
      description:
        'Admin → Platform → Limits & retention shows Usage, Storage, Retention and Runs as four cards with the values in force.'
    });

    // 2 · The Retention editor: choices instead of magic numbers.
    await d.step(2, 'Edit how long things are kept');
    await d.click(page.getByTestId('limits-edit-retention'));
    const drawer = page.getByTestId('limits-drawer');
    await expect(drawer).toBeVisible();
    await d.type(
      drawer.getByLabel(
        `${t('admin.limits.fields.keptChats')}: ${t('admin.limits.mode.deleteAfter')}`
      ),
      '30'
    );
    await d.pause();
    await d.shot({
      slug: '02-retention-editor',
      title: 'Retention editor',
      description:
        'Each field offers a choice, such as Delete after 30 days or Keep forever, with its default and range. Rarely changed periods are under More.'
    });

    // 3 · Saved: the card shows the new value.
    await d.step(3, 'Save: the card shows the new value');
    await d.click(drawer.getByTestId('limits-save'));
    await expect(page.getByTestId('limits-saved')).toBeVisible();
    await expect(page.getByTestId('limits-card-retention')).toContainText('30');
    await d.pause();
    await d.shot({
      slug: '03-saved',
      title: 'Saved',
      description: 'The change applies right away; the Retention card shows 30 days.'
    });

    // 4 · Chat History points to the new page.
    await d.step(4, 'Chat History points to Limits & retention');
    await page.goto('/admin/chat-history');
    const note = page.getByText(t('admin.chatHistory.chats.limitsMoved'));
    await expect(note).toBeVisible();
    await note.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '04-chat-history',
      title: 'Chat History',
      description:
        'Chat History keeps its switches; how long chats and files are kept is set under Limits & retention, with a link there.'
    });

    // 5 · The limits of sub-agents are in the Runs editor.
    await d.step(5, 'The limits of sub-agents are under Runs');
    await page.goto('/admin/limits');
    await d.click(page.getByTestId('limits-edit-runs'));
    const runs = page.getByTestId('limits-drawer');
    await expect(runs).toBeVisible();
    const perAnswer = runs.getByTestId('limit-runs-subAgents-maxPerRun');
    await expect(perAnswer).toContainText(t('admin.limits.value.byLevel'));
    await perAnswer.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.pause();
    await d.shot({
      slug: '05-sub-agent-limits',
      title: 'Limits of sub-agents',
      description:
        'The Runs editor has a block Sub-agents: how many an answer may start, how many work at once per person, and the tool rounds, time, tokens and report length of one sub-agent. Without a number, the level of the app or workflow decides how many an answer may start.'
    });
  }
});
