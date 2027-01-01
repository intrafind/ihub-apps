// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect, request as newRequest } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The account of a person who shared a workflow is deleted: the delete dialog
 * says what happens, and the people it was shared with see the workflow
 * without an owner, with the day it is deleted, and keep it as their own copy.
 */

const NAME = 'Weekly contract check';
const OWNER = { username: 'walkthrough-leaver', password: 'walkthrough-leaver-1' };

/** The account of the owner, or undefined. */
async function ownerOf(request) {
  const response = await request.get('/api/admin/auth/users');
  const { users = {} } = response.ok() ? await response.json() : {};
  return Object.values(users).find(user => user.username === OWNER.username);
}

async function removeAll(request) {
  const owner = await ownerOf(request);
  if (owner) await request.delete(`/api/admin/auth/users/${owner.id}`);
  const list = await request.get('/api/user-workflows');
  for (const item of list.ok() ? (await list.json()).items || [] : []) {
    if (item.permissions?.canDelete) await request.delete(`/api/user-workflows/${item.id}`);
  }
}

defineWalkthrough({
  name: 'shared-workflow-owner-gone',
  title: 'Keep a shared workflow when its owner leaves',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    await removeAll(request);
    await request.put('/api/admin/features', {
      data: { workflows: false, userWorkflows: false }
    });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const features = await request.put('/api/admin/features', {
      data: { workflows: true, userWorkflows: true }
    });
    expect(features.ok(), 'switch on personal workflows').toBe(true);
    await removeAll(request);

    // The owner builds a workflow and shares it with the admins.
    const account = await request.post('/api/admin/auth/users', {
      data: {
        ...OWNER,
        name: 'Lea Winter',
        email: 'lea.winter@example.com',
        internalGroups: ['users']
      }
    });
    expect(account.ok(), await account.text()).toBe(true);
    await page.goto('/workflows');
    const asOwner = await newRequest.newContext({ baseURL: new URL(page.url()).origin });
    try {
      expect((await asOwner.post('/api/auth/local/login', { data: OWNER })).status()).toBe(200);
      const created = await asOwner.post('/api/user-workflows', {
        data: {
          workflow: {
            name: { en: NAME, de: NAME },
            description: { en: 'Lists the contracts that end soon.' },
            schemaVersion: 2,
            steps: [
              { id: 'start', kind: 'start' },
              {
                id: 'check',
                kind: 'agent-step',
                title: { en: 'List the contracts' },
                instructions: 'List the contracts that end soon.',
                after: ['start']
              }
            ],
            results: {}
          }
        }
      });
      expect(created.status(), await created.text()).toBe(201);
      const { id } = await created.json();
      const shared = await asOwner.put(`/api/user-workflows/${id}/shares`, {
        data: { shares: [{ type: 'group', id: 'admins', permission: 'use' }] }
      });
      expect(shared.ok(), await shared.text()).toBe(true);
    } finally {
      await asOwner.dispose();
    }

    // 1 · The admin deletes the account.
    await d.step(1, 'Delete the account of the owner');
    await page.goto('/admin/users');
    await d.click(
      page
        .getByRole('row')
        .filter({ hasText: OWNER.username })
        .getByRole('button', { name: new RegExp(t('common.delete'), 'i') })
    );
    const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).first();
    await expect(dialog).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-delete-account',
      title: 'What happens to shared workflows',
      description: 'The dialog says that workflows the person shared stay for 30 days.'
    });
    await d.click(dialog.getByRole('button', { name: t('common.confirm') }));
    await expect.poll(() => ownerOf(request)).toBeUndefined();

    // 2 · The workflow is still there for the people it was shared with.
    await d.step(2, 'Find the workflow without an owner');
    await page.goto('/workflows');
    const card = page.getByTestId('user-workflow-card').filter({ hasText: NAME });
    await expect(card).toContainText(t('workflows.personal.card.noOwner'));
    await card.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '02-no-owner',
      title: 'A shared workflow without an owner',
      description:
        'The card says that the workflow no longer runs, on which day it is deleted, and that a copy keeps it.'
    });

    // 3 · A copy belongs to whoever makes it.
    await d.step(3, 'Make a copy to keep it');
    await d.click(
      card.getByRole('button', { name: t('workflows.personal.actions.more', { name: NAME }) })
    );
    await d.click(page.getByRole('menuitem', { name: t('workflows.personal.actions.duplicate') }));
    await expect
      .poll(async () => {
        const mine = await (await request.get('/api/user-workflows?scope=mine')).json();
        return mine.items.length;
      })
      .toBe(1);
    await page.goto('/workflows');
    await expect(page.getByTestId('user-workflow-card')).toHaveCount(2);
    await d.pause();
    await d.shot({
      slug: '03-copy',
      title: 'Your own copy',
      description: 'The copy belongs to the person who made it, and runs as usual.'
    });
  }
});
