// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomBytes } from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough } from './kit.js';

/**
 * What a content admin manages now: besides apps, prompts and projects also
 * skills and workflows, and the marketplace for apps, prompts, skills and
 * workflows. The journey starts as the default admin, who switches the skills,
 * workflows and marketplace features on and adds a member of the shipped
 * `content-admins` group, then signs in as that member.
 *
 * The cleanup signs in as the admin again, deletes the member and switches the
 * features off, so every look starts from a fresh install's state.
 */

const CONTENT_ADMIN = Object.freeze({
  username: 'walkthrough-content-admin',
  password: randomBytes(18).toString('base64url')
});
const FEATURES = { skills: true, workflows: true, marketplace: true };

let createdUserId = null;

/** Sign the context's requests in as a local account. */
async function signIn(request, user) {
  const response = await request.post('/api/auth/local/login', {
    data: { username: user.username, password: user.password }
  });
  if (!response.ok()) throw new Error(`Sign-in of ${user.username} failed: ${response.status()}`);
}

defineWalkthrough({
  name: 'content-admin-scope',
  title: 'Content admins manage skills, workflows and marketplace content',
  looks: ['de'],
  cleanup: async ({ request }) => {
    await signIn(request, ADMIN);
    if (createdUserId) {
      const removed = await request.delete(`/api/admin/auth/users/${createdUserId}`);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the content admin failed: HTTP ${removed.status()}`);
      }
      createdUserId = null;
    }
    const off = await request.put('/api/admin/features', {
      data: { skills: false, workflows: false, marketplace: false }
    });
    if (!off.ok()) throw new Error(`Switching the features off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', { data: FEATURES });
    expect(on.ok(), 'switch skills, workflows and the marketplace on').toBe(true);

    // 1 · The admin's group editor: the permission says what it covers now.
    await page.goto('/admin/groups/content-admins');
    const permission = page.getByText(t('admin.groups.contentAdmin'), { exact: true });
    await expect(permission).toBeVisible();
    await permission.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'An admin opens the Content Admins group');
    await d.point(permission);
    await d.pause();
    await d.shot({
      slug: '01-permission',
      title: 'The Content Admin permission',
      description:
        'The permission of the shipped Content Admins group now names apps, prompts, skills, workflows and projects, and its help says that its members also install them from the marketplace.'
    });

    // A member of the group, signed in in place of the admin.
    const created = await page.request.post('/api/admin/auth/users', {
      data: {
        ...CONTENT_ADMIN,
        name: 'Carla Content',
        internalGroups: ['content-admins']
      }
    });
    expect(created.ok(), 'create the content admin').toBe(true);
    createdUserId = (await created.json()).id;
    await signIn(page.request, CONTENT_ADMIN);

    // 2 · The content admin's admin menu: skills, workflows and the marketplace.
    await page.goto('/admin/apps');
    const nav = page.getByRole('navigation').first();
    const skillsLink = nav.getByRole('link', { name: t('admin.nav.skills'), exact: true });
    await expect(skillsLink).toBeVisible();
    await expect(nav.getByRole('link', { name: t('admin.nav.models'), exact: true })).toHaveCount(
      0
    );
    await d.step(2, 'A content admin sees Skills, Workflows and Marketplace');
    await d.point(skillsLink);
    await d.pause();
    await d.shot({
      slug: '02-menu',
      title: 'The admin menu of a content admin',
      description:
        'Next to Apps, Prompts and Projects the menu now holds Skills, Workflows and Marketplace. Models, users, integrations and the platform pages are not there.'
    });

    // 3 · Workflows: editable, without the executions of all users.
    await page.goto('/admin/workflows');
    const create = page.getByRole('button', { name: t('admin.workflows.createNew') });
    await expect(create).toBeVisible();
    await expect(
      page.getByRole('button', { name: t('admin.workflows.viewExecutions') })
    ).toHaveCount(0);
    await d.step(3, 'Workflows can be created and edited');
    await d.point(create);
    await d.pause();
    await d.shot({
      slug: '03-workflows',
      title: 'Workflows for a content admin',
      description:
        'The content admin lists, creates, edits, switches and deletes workflows. View Executions, the runs of all users, stays with admins.'
    });

    // 4 · The marketplace: content types only, no registries.
    await page.goto('/admin/marketplace');
    const heading = page.getByRole('heading', { name: t('admin.nav.marketplace') });
    await expect(heading).toBeVisible();
    await expect(
      page.getByRole('link', { name: t('admin.marketplace.manageRegistries') })
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: new RegExp(t('admin.marketplace.types.models')) })
    ).toHaveCount(0);
    await d.step(4, 'The marketplace offers apps, prompts, skills and workflows');
    await d.pause();
    await d.shot({
      slug: '04-marketplace',
      title: 'The marketplace for a content admin',
      description:
        'The tabs offer apps, prompts, skills and workflows. Models, integrations and Manage Registries are not shown; the server refuses them too.'
    });
  }
});
