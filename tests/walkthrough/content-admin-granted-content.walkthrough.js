// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomBytes } from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough } from './kit.js';

/**
 * A content admin manages only the apps and prompts their groups grant
 * (#4339). The journey starts as the default admin, who narrows what every
 * signed-in user gets (the shipped `authenticated` group grants every app and
 * prompt), adds a content-admin group that grants two apps and one prompt,
 * and a member of it. Then it signs in as that member.
 *
 * The cleanup signs in as the admin again, deletes the member and the group
 * and puts the `authenticated` group back as it was.
 */

const GROUP_ID = 'walkthrough-editors';
const EDITOR = Object.freeze({
  username: 'walkthrough-editor',
  password: randomBytes(18).toString('base64url')
});
const GRANTED_APPS = ['chat', 'email-composer'];
const GRANTED_PROMPTS = ['summarize'];
const OTHER_APP = 'meeting-briefing';

let createdUserId = null;
let createdGroup = false;
/** The groups every signed-in user carries, as they were before the journey. */
const groupsBefore = {};

async function signIn(request, user) {
  const response = await request.post('/api/auth/local/login', {
    data: { username: user.username, password: user.password }
  });
  if (!response.ok()) throw new Error(`Sign-in of ${user.username} failed: ${response.status()}`);
}

async function putGroup(request, id, group) {
  const response = await request.put(`/api/admin/groups/${id}`, { data: group });
  if (!response.ok()) throw new Error(`Saving group ${id} failed: HTTP ${response.status()}`);
}

defineWalkthrough({
  name: 'content-admin-granted-content',
  title: 'Content admins manage only the apps and prompts their groups grant',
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
    if (createdGroup) {
      const removed = await request.delete(`/api/admin/groups/${GROUP_ID}`);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting the group failed: HTTP ${removed.status()}`);
      }
      createdGroup = false;
    }
    for (const [id, group] of Object.entries(groupsBefore)) {
      await putGroup(request, id, group);
      delete groupsBefore[id];
    }
  },
  journey: async ({ page, d }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // Every signed-in user gets what `authenticated` and the `anonymous` group
    // it inherits grant (on a fresh install: every app and prompt). Narrow
    // both, so the content admin's own group decides what they manage.
    const groups = await page.request.get('/api/admin/groups');
    expect(groups.ok(), 'read the groups').toBe(true);
    const stored = (await groups.json()).groups;
    for (const id of ['authenticated', 'anonymous']) {
      groupsBefore[id] = stored[id];
      await putGroup(page.request, id, {
        ...stored[id],
        permissions: { ...stored[id].permissions, apps: [], prompts: [] }
      });
    }

    const group = await page.request.post('/api/admin/groups', {
      data: {
        id: GROUP_ID,
        name: 'Marketing editors',
        description: 'Content admins of the marketing apps',
        inherits: [],
        permissions: {
          apps: GRANTED_APPS,
          prompts: GRANTED_PROMPTS,
          models: ['*'],
          contentAdmin: true,
          adminAccess: false
        }
      }
    });
    expect(group.ok(), 'create the content-admin group').toBe(true);
    createdGroup = true;

    const created = await page.request.post('/api/admin/auth/users', {
      data: { ...EDITOR, name: 'Erin Editor', internalGroups: [GROUP_ID] }
    });
    expect(created.ok(), 'create the content admin').toBe(true);
    createdUserId = (await created.json()).id;
    await signIn(page.request, EDITOR);

    // 1 · The apps list: only the two apps the group grants.
    await page.goto('/admin/apps');
    const chatRow = page.getByText('chat', { exact: true }).first();
    await expect(chatRow).toBeVisible();
    await expect(page.getByText(OTHER_APP, { exact: true })).toHaveCount(0);
    await d.step(1, 'A content admin sees only the apps their group grants');
    await d.pause();
    await d.shot({
      slug: '01-apps',
      title: 'The apps of a content admin',
      description:
        'The group Marketing editors grants two apps, so the list shows those two. The other apps of the installation are not listed.'
    });

    // 2 · The prompts list: only the granted prompt.
    await page.goto('/admin/prompts');
    await expect(page.getByText('summarize', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('translate-de', { exact: true })).toHaveCount(0);
    await d.step(2, 'The same holds for prompts');
    await d.pause();
    await d.shot({
      slug: '02-prompts',
      title: 'The prompts of a content admin',
      description: 'Only the prompt the group grants is listed.'
    });

    // 3 · Another app by its address: refused.
    const refused = await page.request.get(`/api/admin/apps/${OTHER_APP}`);
    expect(refused.status(), 'the server refuses another app').toBe(403);
    await page.goto(`/admin/apps/${OTHER_APP}`);
    await d.step(3, 'Opening another app by its address is refused');
    await d.pause();
    await d.shot({
      slug: '03-other-app',
      title: 'An app the group does not grant',
      description:
        'Opening another app by its address shows an error instead of the editor. The server refuses to show, change, publish or delete it.'
    });
  }
});
