// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Scheduled tasks are now called Scheduled (#3783): the sidebar entry and the
 * page say "Scheduled" ("Geplant"), the page lives under /scheduled, a task's
 * notes are called Notes, and a run shows the state badge every run uses. An
 * old /tasks link opens the same page.
 *
 * The task is created through `POST /api/schedules`; its run answers with the
 * stub model of the end-to-end stack. The cleanup deletes the tasks the
 * journey made, with their run chats.
 */

const NAME = 'Morning digest';

defineWalkthrough({
  name: 'scheduled-rename',
  title: 'Scheduled: the new name of scheduled tasks',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const list = await request.get('/api/schedules');
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (list.status() === 401) return;
    if (!list.ok()) throw new Error(`Listing the schedules failed: HTTP ${list.status()}`);
    for (const task of (await list.json()).items || []) {
      const deleted = await request.delete(`/api/schedules/${task.id}?deleteChats=1`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a schedule failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const created = await page.request.post('/api/schedules', {
      data: {
        name: NAME,
        appId: 'chat',
        instructions: 'Summarise what is new for {{run_time}} in one line.',
        schedule: { type: 'weekdays', time: '08:00' },
        memory: { enabled: true }
      }
    });
    expect(created.status(), 'create the schedule').toBe(201);
    const task = await created.json();

    // 1 · The sidebar entry and the page are called Scheduled.
    await page.goto('/apps');
    const entry = page.getByRole('link', { name: t('sidebar.tasks') }).first();
    await expect(entry).toBeVisible();
    await d.step(1, 'Open Scheduled from the sidebar');
    await d.click(entry);
    await expect(page).toHaveURL(/\/scheduled$/);
    await expect(
      page.getByRole('heading', { name: t('scheduledTasks.title'), exact: true }).first()
    ).toBeVisible();
    await expect(page.getByRole('link', { name: NAME })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-scheduled',
      title: 'Scheduled',
      description:
        'The sidebar entry and the page of your scheduled tasks are called Scheduled (Geplant) and live under /scheduled. The tasks themselves did not change.'
    });

    // 2 · A task: its notes are called Notes; a run shows the shared state badge.
    await d.step(2, 'Open the task and run it now');
    await d.click(page.getByRole('link', { name: NAME }));
    await expect(page).toHaveURL(new RegExp(`/scheduled/${task.id}$`));
    await d.click(page.getByRole('button', { name: t('scheduledTasks.runNow') }));
    await expect(
      page.getByRole('link', { name: t('scheduledTasks.openChat') }).first()
    ).toBeVisible({ timeout: 60_000 });
    const notes = page.getByRole('heading', {
      name: t('scheduledTasks.memory.title'),
      exact: true
    });
    await expect(notes).toBeVisible();
    // The finished run's state badge, shown with the Notes card above it.
    const done = page.locator('[data-testid="run-state-badge"][data-state="done"]').first();
    await expect(done).toBeVisible({ timeout: 60_000 });
    await done.evaluate(el => el.scrollIntoView({ block: 'end' }));
    await d.pause();
    await d.shot({
      slug: '02-task',
      title: 'Notes and the run state',
      description:
        'The task page calls the notes the task keeps between runs Notes (Notizen), not Memory. The run history shows the state badge every run in iHub uses, here Done.'
    });

    // 3 · An old link opens the same page.
    await d.step(3, 'Open an old /tasks link');
    await page.goto(`/tasks/${task.id}`);
    await expect(page).toHaveURL(new RegExp(`/scheduled/${task.id}$`));
    await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-old-link',
      title: 'Old links still work',
      description:
        'A bookmark or a link in an old chat to /tasks/<id> opens the same task under /scheduled/<id>.'
    });
  }
});
