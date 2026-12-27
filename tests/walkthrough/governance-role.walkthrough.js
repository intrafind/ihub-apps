// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough, signInByApi } from './kit.js';

/**
 * Admin → Governance and Admin → Backup & Restore: an admin gives themselves the
 * right to read other people's chats, person by person, and can then include chats in a
 * backup. The list of groups only leads to the page. A member without admin rights opens the same
 * page and no other. The admin leaves the group again afterwards.
 */

const MEMBERS = '/api/admin/governance/members';
const ADMIN_ID = 'user_demo_admin';

/** A member of Governance without admin rights. */
const MEMBER = Object.freeze({
  username: 'walkthrough-gwen',
  // A throwaway account of this run: a new password each time.
  password: randomUUID(),
  name: 'Gwen Governance'
});

async function acceptDisclaimer(request) {
  const current = await request.get('/api/disclaimer/acknowledgements/me');
  if (!current.ok()) return;
  const { version, acknowledged } = await current.json();
  if (acknowledged || !version) return;
  await request.post('/api/disclaimer/acknowledgements/me', { data: { version } });
}

async function memberId(request) {
  const response = await request.get('/api/admin/auth/users');
  const { users } = await response.json();
  return Object.values(users).find(user => user.username === MEMBER.username)?.id || null;
}

/** Create the member the way an admin does. */
async function addMember(request) {
  const user = await request.post('/api/admin/auth/users', {
    data: { ...MEMBER, internalGroups: ['users'] }
  });
  if (!user.ok()) throw new Error(`Creating the member failed: HTTP ${user.status()}`);
  const added = await request.post(MEMBERS, { data: { userIds: [await memberId(request)] } });
  if (!added.ok()) throw new Error(`Adding the member failed: HTTP ${added.status()}`);
}

defineWalkthrough({
  name: 'governance-role',
  title: 'Decide who may read other people’s chats',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    // The context's request carries the cookie of whoever signed in last.
    await signInByApi({ request }, ADMIN);
    const id = await memberId(request);
    if (id) await request.delete(`/api/admin/auth/users/${id}`);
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

    // 7 · A member without admin rights gets this page of the admin area and no other.
    await d.step(7, 'Open the page as a member without admin rights');
    const { request } = page.context();
    await addMember(request);
    await signInByApi(page.context(), MEMBER);
    await acceptDisclaimer(request);
    expect((await request.get('/api/admin/auth/users')).status()).toBe(403);
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/admin\/governance$/, { timeout: 20_000 });
    await expect(page.getByTestId('group-members-list')).toContainText(MEMBER.name);
    await expect(page.getByTestId('group-members-candidates')).toBeVisible();
    await d.point(page.getByTestId('group-members-list'));
    await d.pause();
    await d.shot({
      slug: '07-member-without-admin-rights',
      title: 'A member without admin rights',
      description: 'The admin area holds the Governance page only. Other addresses lead back to it.'
    });

    // 8 · Whoever leaves the group is out of the admin area at once.
    await d.step(8, 'Leave the group');
    await page
      .getByTestId('group-members-list')
      .getByRole('listitem')
      .filter({ hasText: MEMBER.name })
      .getByRole('button')
      .click();
    await expect(page.getByText(t('admin.noAdminAccess'))).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '08-out-of-the-admin-area',
      title: 'Out of the admin area',
      description: 'The change applies at once: without the right, the admin area is closed again.'
    });
  }
});
