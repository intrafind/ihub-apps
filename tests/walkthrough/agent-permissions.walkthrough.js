// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Three group permissions for agents: "Use agents", "Publish agents" and
 * "Share agents" on the group page, below the personal workflow rows. After an
 * upgrade the Users group may use and share agents and may not publish them;
 * the journey lets it publish
 * them, saves, and the cleanup takes the permission away again through
 * `PUT /api/admin/groups/users`.
 */

const GROUP = 'users';

defineWalkthrough({
  name: 'agent-permissions',
  title: 'Group permissions for agents: use, publish and share',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const response = await request.put(`/api/admin/groups/${GROUP}`, {
      data: { permissions: { publishAgents: false } }
    });
    if (response.status() === 401) return;
    if (!response.ok()) throw new Error(`Restoring the group failed: HTTP ${response.status()}`);
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // 1 · The group page shows the three rows with their hints.
    await page.goto(`/admin/groups/${GROUP}`);
    const use = page.getByRole('checkbox', { name: t('admin.groups.agents') });
    const publish = page.getByRole('checkbox', { name: t('admin.groups.publishAgents') });
    const share = page.getByRole('checkbox', { name: t('admin.groups.agentSharing') });
    await expect(use).toBeChecked();
    await expect(publish).not.toBeChecked();
    await expect(share).toBeChecked();
    await share.scrollIntoViewIfNeeded();
    await d.step(1, 'A group decides who may use, publish and share agents');
    await d.pause();
    await d.shot({
      slug: '01-agent-permissions',
      title: 'Use agents, Publish agents and Share agents on the group page',
      description:
        'Admin → Groups → Users: after an upgrade the group may use and share agents and may not publish them. Each row says what it allows.'
    });

    // 2 · Let the group publish agents and save.
    await d.step(2, 'Let the group publish agents');
    await d.click(publish);
    await expect(publish).toBeChecked();
    await d.click(page.getByRole('button', { name: t('admin.ui.save') }));
    await page.waitForURL(/\/admin\/groups$/);
    const stored = await page.request.get('/api/admin/groups');
    expect(stored.ok()).toBe(true);
    const body = await stored.json();
    expect(body.groups[GROUP].permissions.publishAgents).toBe(true);

    // 3 · Reopened, the group shows the permission it got.
    await page.goto(`/admin/groups/${GROUP}`);
    await expect(publish).toBeChecked();
    await share.scrollIntoViewIfNeeded();
    await d.step(3, 'Saved: the group may publish agents');
    await d.pause();
    await d.shot({
      slug: '02-publish-saved',
      title: 'Publish agents saved',
      description: 'The group page after saving: all three agent permissions are on for Users.'
    });
  }
});
