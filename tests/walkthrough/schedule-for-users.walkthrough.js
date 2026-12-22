// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough, signInByApi } from './kit.js';

/**
 * An admin sets up a scheduled task for users: Admin → Scheduled Tasks → Set
 * up for users. Each user gets a copy that runs as them; the user sees who set
 * it up and can pause or delete it, but not change it. The admin changes it
 * later for everyone at once.
 *
 * The journey signs in as the demo user for one step and back as the admin.
 * The cleanup signs in as the admin and deletes every assigned task.
 */

const NAME = 'Team morning digest';

/**
 * A signed-in account confirms the disclaimer once; the demo user has not, so
 * it would sit over the page after switching to them.
 */
async function acceptDisclaimer(context) {
  const current = await context.request.get('/api/disclaimer/acknowledgements/me');
  if (!current.ok()) return;
  const { version, acknowledged } = await current.json();
  if (acknowledged || !version) return;
  await context.request.post('/api/disclaimer/acknowledgements/me', { data: { version } });
}
const ASSIGNMENTS = '/api/admin/schedule-assignments';

defineWalkthrough({
  name: 'schedule-for-users',
  title: 'Set up a scheduled task for users',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const login = await request.post('/api/auth/local/login', { data: ADMIN });
    if (!login.ok()) return;
    const list = await request.get(ASSIGNMENTS);
    if (!list.ok()) throw new Error(`Listing the assigned tasks failed: HTTP ${list.status()}`);
    for (const item of (await list.json()).items || []) {
      const deleted = await request.delete(`${ASSIGNMENTS}/${item.id}?deleteChats=1`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting an assigned task failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // 1 · The admin page has a section for tasks set up for users.
    await page.goto('/admin/scheduled-tasks');
    const section = page.getByRole('region', { name: t('admin.scheduledTasks.assigned.title') });
    await expect(section).toBeVisible();
    await d.step(1, 'Set up a task for users');
    await d.click(
      section.getByRole('link', { name: t('admin.scheduledTasks.assigned.new'), exact: true })
    );
    await expect(page).toHaveURL(/\/admin\/scheduled-tasks\/assigned\/new$/);

    // 2 · Pick the users and fill in the task.
    const users = page.getByRole('list', { name: t('admin.scheduledTasks.assigned.users') });
    await expect(users.getByRole('checkbox').first()).toBeVisible();
    await d.click(
      users.getByRole('listitem').filter({ hasText: 'Demo User' }).getByRole('checkbox')
    );
    await d.click(
      users.getByRole('listitem').filter({ hasText: 'Demo Administrator' }).getByRole('checkbox')
    );
    await page.locator('#asg-name').fill(NAME);
    await page.locator('#asg-app').selectOption('web-chat');
    await page
      .getByLabel(t('scheduledTasks.fields.instructions'))
      .fill('List what changed in our projects since {{last_run_at}}, in five bullet points.');
    await d.pause();
    await d.shot({
      slug: '01-set-up',
      title: 'Set up a task for users',
      description:
        'The admin picks the users and fills in the task like their own. Each user gets a copy that runs as them, with their permissions.'
    });

    // 3 · The same choices as the user's own editor: tools and integrations,
    // starting from the app's defaults, sources, notes and how long runs stay.
    const tools = page.getByRole('region', { name: t('scheduledTasks.fields.tools') });
    await expect(
      tools.getByRole('button', { name: t('scheduledTasks.tools.reset.toApp') })
    ).toBeVisible();
    await tools.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '02-tools',
      title: 'Tools and integrations',
      description:
        "The admin picks what the runs may use, as a user does for their own task. It starts with the app's defaults; each user's runs use their own connections."
    });
    const files = page.getByTestId('task-files-section');
    await d.click(files.getByRole('button', { name: t('scheduledTasks.sources.add') }));
    const dialog = page.getByRole('dialog');
    await dialog.locator('#project-item-file').setInputFiles({
      name: 'style-guide.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Style guide\n\nShort bullet points, newest first.')
    });
    await d.click(dialog.getByRole('button', { name: t('projects.addItem.submit'), exact: true }));
    await expect(dialog).toBeHidden();
    await expect(files.getByText('style-guide.md')).toBeVisible();
    await files.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-files-and-runs',
      title: 'Sources',
      description:
        'The admin adds sources once; every user’s copy gets them when the task is set up.'
    });
    await d.click(page.getByRole('button', { name: /Set up for 2|Für 2 Benutzer einrichten/ }));

    // 4 · The list shows the task with its users.
    await expect(page).toHaveURL(/\/admin\/scheduled-tasks$/);
    const assigned = page.getByRole('region', { name: t('admin.scheduledTasks.assigned.title') });
    const row = assigned.getByRole('row').filter({ hasText: NAME });
    await expect(row).toBeVisible();
    await d.step(2, 'Every user has their own copy');
    await row.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '04-assigned',
      title: 'Set up for users',
      description:
        'The list shows the task, its users and their states, and who changed it last. Pause for all, Change and Delete act on every copy.'
    });

    // 5 · The user sees the copy, who set it up, and cannot edit it.
    await d.step(3, 'The user sees who set it up');
    await signInByApi(page.context(), USER);
    await acceptDisclaimer(page.context());
    await page.goto('/scheduled');
    await d.click(page.getByRole('link', { name: NAME }));
    await expect(page.getByText(t('scheduledTasks.managed.badge')).first()).toBeVisible();
    await expect(page.getByRole('link', { name: t('common.edit') })).toHaveCount(0);
    await d.pause();
    await d.shot({
      slug: '05-users-view',
      title: 'The user’s copy',
      description:
        'The user sees that an administrator set the task up. They can run, pause or delete it, but there is no Edit: only an administrator changes it.'
    });

    // 6 · The admin changes it later, for every user at once.
    await d.step(4, 'Change it later for everyone');
    await signInByApi(page.context(), ADMIN);
    await page.goto('/admin/scheduled-tasks');
    const changed = page
      .getByRole('region', { name: t('admin.scheduledTasks.assigned.title') })
      .getByRole('row')
      .filter({ hasText: NAME });
    await d.click(changed.getByRole('link', { name: new RegExp(NAME) }));
    const instructions = page.locator('#asg-instructions');
    await expect(instructions).toHaveValue(/five bullet points/);
    await instructions.fill(
      'List what changed in our projects since {{last_run_at}}, in three bullet points, newest first.'
    );
    await d.pause();
    await d.shot({
      slug: '06-change',
      title: 'Change it later',
      description:
        'Change opens the same form with each user’s state. Saving updates every copy; each keeps its runs, notes and a pause its user chose.'
    });
    await d.click(page.getByRole('button', { name: t('common.save'), exact: true }));
    await expect(page).toHaveURL(/\/admin\/scheduled-tasks$/);
  }
});
