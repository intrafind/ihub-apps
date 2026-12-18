// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A group keeps its members' chats for a different time: the Retention
 * section of the group page (Default, Delete after …, Keep forever), and on
 * Admin → Platform → Limits & retention the group listed among those that
 * change Retention, plus the cap "Longest a group may keep".
 *
 * The journey keeps the chats of the Users group for 365 days; the cleanup
 * removes the group's retention through `PUT /api/admin/groups/users`.
 */

const GROUP = 'users';

defineWalkthrough({
  name: 'group-retention',
  title: 'Retention per group: keep chats longer for a team',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const response = await request.put(`/api/admin/groups/${GROUP}`, {
      data: { retention: null }
    });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (response.status() === 401) return;
    if (!response.ok()) throw new Error(`Restoring the group failed: HTTP ${response.status()}`);
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // 1 · The group page has a Retention section; every field starts on Default.
    await page.goto(`/admin/groups/${GROUP}`);
    const section = page.getByTestId('group-retention');
    await expect(section).toBeVisible();
    const kept = section.getByTestId('group-retention-keptChatsDays');
    await expect(kept.getByRole('radio').first()).toBeChecked();
    await section.scrollIntoViewIfNeeded();
    await d.step(1, 'A group sets how long its members’ chats are kept');
    await d.pause();
    await d.shot({
      slug: '01-group-retention',
      title: 'Retention on the group page',
      description:
        'Admin → Groups → a group: the Retention section. Each field starts on Default and names the value of the installation.'
    });

    // 2 · Keep the members' chats for a year.
    await d.step(2, 'Keep the chats of this group for a year');
    await d.click(kept.getByRole('radio', { name: t('admin.limits.mode.deleteAfter') }));
    const amount = kept.getByRole('spinbutton');
    await amount.fill('');
    await d.type(amount, '365');
    await d.pause();
    await d.shot({
      slug: '02-delete-after-365',
      title: 'Delete after 365 days',
      description:
        'Delete after starts from the value in force; Keep forever is a choice of its own. If a person is in several groups, the group that keeps longest counts.'
    });

    // 3 · Saved; Limits & retention lists the group under Retention.
    await d.step(3, 'Save: Limits & retention names the group');
    await d.click(page.getByRole('button', { name: t('admin.ui.save') }));
    await page.waitForURL(/\/admin\/groups$/);
    await page.goto('/admin/limits');
    const overrides = page.getByTestId('limits-group-overrides');
    await expect(overrides).toContainText(t('admin.limits.categories.retention.title'));
    await overrides.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-limits-overrides',
      title: 'Groups that change Retention',
      description:
        'Under the cards, Limits & retention lists the groups that change a value for their members, now including Retention.'
    });

    // 4 · The installation can cap how long a group may keep.
    await d.step(4, 'Cap how long any group may keep');
    await d.click(page.getByTestId('limits-edit-retention'));
    const drawer = page.getByTestId('limits-drawer');
    const cap = drawer.getByTestId('limit-retention-groupMax');
    await expect(cap).toBeVisible();
    await cap.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '04-group-cap',
      title: 'Longest a group may keep',
      description:
        'Retention → Groups: Longest a group may keep caps the kept chats and original files that groups set. No limit lets a group keep them forever.'
    });
  }
});
