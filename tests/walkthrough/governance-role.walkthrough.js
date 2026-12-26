// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Governance and Admin → Backup & Restore: an admin gives themselves the
 * right to read other people's chats, person by person, and can then include chats in a
 * backup. The list of groups only leads to the page. The admin leaves the group again afterwards.
 */

const MEMBERS = '/api/admin/governance/members';
const ADMIN_ID = 'user_demo_admin';

defineWalkthrough({
  name: 'governance-role',
  title: 'Decide who may read other people’s chats',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await request.delete(`${MEMBERS}/${ADMIN_ID}`);
  },
  journey: async ({ page, d, t }) => {
    // 1 · A backup of an admin who is not in the group: no chats.
    await d.step(1, 'Choose what goes into a backup');
    await page.goto('/admin/backup');
    const sections = page.getByTestId('backup-sections');
    await expect(sections).toBeVisible({ timeout: 20_000 });
    const content = sections.getByRole('checkbox', {
      name: t('admin.backup.sections.content.label')
    });
    await expect(content).toBeDisabled();
    await sections.scrollIntoViewIfNeeded();
    await d.point(sections);
    await d.pause();
    await d.shot({
      slug: '01-backup-choice',
      title: 'What goes into the backup',
      description:
        'An admin chooses the parts of a backup. Chats and files are locked: they take the Governance group.'
    });

    // 2 · The page that decides it.
    await d.step(2, 'Open the Governance page');
    await sections.getByRole('link').click();
    const notice = page.getByTestId('governance-right');
    await expect(notice).toBeVisible({ timeout: 20_000 });
    await d.point(notice);
    await d.pause();
    await d.shot({
      slug: '02-governance-page',
      title: 'The Governance page',
      description: 'What members may do, who they are, and the record of every change.'
    });

    // 3 · One person joins.
    await d.step(3, 'Add yourself, person by person');
    const members = page.getByTestId('group-members');
    await members.scrollIntoViewIfNeeded();
    await members.getByRole('searchbox').fill('admin');
    await members.getByRole('checkbox').first().check();
    await members.getByRole('button', { name: /1/ }).click();
    await expect(page.getByTestId('group-members-list')).toBeVisible();
    await members.scrollIntoViewIfNeeded();
    await d.point(page.getByTestId('group-members-list'));
    await d.pause();
    await d.shot({
      slug: '03-member-added',
      title: 'A member of Governance',
      description: 'The admin may read now. The change applies at once and is on record below.'
    });

    // 4 · The list of groups shows it and changes nothing.
    await d.step(4, 'Find it among the groups');
    await page.goto('/admin/groups');
    const open = page.getByRole('button', { name: t('admin.governance.open') }).first();
    await expect(open).toBeVisible({ timeout: 20_000 });
    await open.scrollIntoViewIfNeeded();
    await d.point(open);
    await d.pause();
    await d.shot({
      slug: '04-groups-list',
      title: 'Governance in the list of groups',
      description: 'The group cannot be edited, cloned or deleted here. The row leads to its page.'
    });

    // 5 · With the role, chats can go into the backup.
    await d.step(5, 'Include chats and files in the backup');
    await page.goto('/admin/backup');
    await expect(content).toBeEnabled({ timeout: 20_000 });
    await content.check();
    await sections.scrollIntoViewIfNeeded();
    await d.point(content);
    await d.pause();
    await d.shot({
      slug: '05-backup-with-chats',
      title: 'A backup with chats',
      description: 'A member of the Governance group can include chats, files and other content.'
    });

    // 6 · The audit log names the change.
    await d.step(6, 'See the change in the audit log');
    await page.goto('/admin/audit-log');
    const entry = page.getByText(/May now read other people's chats/).first();
    await expect(entry).toBeVisible({ timeout: 20_000 });
    await d.point(entry);
    await d.pause();
    await d.shot({
      slug: '06-audit-log',
      title: 'The entry in the audit log',
      description: 'Who may read other people’s chats, and since when, is on record.'
    });
  }
});
