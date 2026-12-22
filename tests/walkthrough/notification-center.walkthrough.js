// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The notification center: a scheduled run finished while the person was
 * elsewhere, so the bell in the sidebar shows a dot. The panel lists it with
 * an announcement; "Show all notifications" opens the Activity tab. An admin
 * writes a maintenance announcement under Admin → Announcements, and everyone
 * sees it as a banner above the page until they hide it.
 *
 * The run answers with the stub model of the end-to-end stack. The cleanup
 * deletes the task, the announcements and the notifications, and switches the
 * preview features off again.
 */

const TASK = 'Morning digest';
const INFO = {
  en: 'Smart collections are here: group documents once and use them in every app.',
  de: 'Smarte Sammlungen sind da: Dokumente einmal gruppieren und in jeder App nutzen.'
};
const MAINTENANCE = {
  en: 'Maintenance on Saturday from 8:00 to 10:00. iHub is not available.',
  de: 'Wartung am Samstag von 8:00 bis 10:00. iHub ist nicht erreichbar.'
};

defineWalkthrough({
  name: 'notification-center',
  title: 'Notifications: what happened while you were away',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const tasks = await request.get('/api/schedules');
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (tasks.status() === 401) return;
    for (const task of (await tasks.json()).items || []) {
      await request.delete(`/api/schedules/${task.id}?deleteChats=1`);
    }
    const announcements = await request.get('/api/admin/announcements');
    if (announcements.ok()) {
      for (const item of (await announcements.json()).items || []) {
        await request.delete(`/api/admin/announcements/${item.id}`);
      }
    }
    const notifications = await request.get('/api/notifications?limit=100');
    if (notifications.ok()) {
      for (const item of (await notifications.json()).items || []) {
        await request.delete(`/api/notifications/${item.id}`);
      }
    }
    const off = await request.put('/api/admin/features', {
      data: { notifications: false, activity: false }
    });
    if (!off.ok()) throw new Error(`Switching the features off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t, look }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', {
      data: { notifications: true, activity: true }
    });
    expect(on.ok()).toBe(true);

    // An announcement for everyone, and a task run that finishes in the background.
    const info = await page.request.post('/api/admin/announcements', {
      data: {
        text: INFO,
        level: 'info',
        endsAt: new Date(Date.now() + 7 * 86_400_000).toISOString()
      }
    });
    expect(info.status(), 'create the announcement').toBe(201);
    const created = await page.request.post('/api/schedules', {
      data: {
        name: TASK,
        appId: 'chat',
        instructions: 'Summarise what is new today in one line.',
        schedule: { type: 'weekdays', time: '08:00' }
      }
    });
    expect(created.status(), 'create the schedule').toBe(201);
    const task = await created.json();
    const run = await page.request.post(`/api/schedules/${task.id}/_run`);
    expect(run.ok(), 'run the schedule').toBe(true);
    await expect
      .poll(
        async () => {
          const list = await page.request.get('/api/notifications');
          return ((await list.json()).items || []).length;
        },
        { timeout: 60_000 }
      )
      .toBeGreaterThan(0);

    // 1 · The bell has a dot; the panel lists the run and the announcement.
    await page.goto('/apps');
    const bell = page.getByTestId('notification-bell').filter({ visible: true }).first();
    await expect(bell).toBeVisible();
    await expect(bell.getByTestId('notification-bell-dot')).toBeVisible({ timeout: 15_000 });
    await d.step(1, 'The bell shows that something happened');
    await d.click(bell);
    const panel = page.getByTestId('notification-panel');
    await expect(panel.getByTestId('notification-row').first()).toBeVisible();
    await expect(panel.getByTestId('announcement-row')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-panel',
      title: 'The notifications panel',
      description:
        'The bell in the sidebar opens the panel: the announcement for everyone, then what happened today, here a scheduled task that finished. Each row opens what it is about; its menu marks it unread, removes it or mutes the task.'
    });

    // 2 · Show all: the Notifications tab of Activity.
    await d.step(2, 'Show all notifications');
    await d.click(panel.getByRole('link', { name: t('notifications.showAll') }));
    await expect(page).toHaveURL(/\/activity\/notifications$/);
    await expect(page.getByTestId('activity-tabs')).toBeVisible();
    await expect(page.getByTestId('notification-row').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-activity-tab',
      title: 'Notifications on the Activity page',
      description:
        'Activity has two tabs, Now and Notifications. The Notifications tab lists everything of the last 30 days, with filters for unread ones, failures and announcements.'
    });

    // 3 · An admin writes a maintenance announcement.
    await d.step(3, 'An admin announces maintenance');
    await page.goto('/admin/announcements');
    await d.click(page.getByTestId('announcement-new'));
    const form = page.getByTestId('announcement-form');
    await form.getByRole('radio', { name: t('admin.announcements.kinds.maintenance') }).check();
    await d.type(form.getByLabel(t('admin.announcements.text'), { exact: true }), MAINTENANCE.en);
    await form.getByRole('tab', { name: 'Deutsch' }).click();
    await form.getByLabel(t('admin.announcements.text'), { exact: true }).fill(MAINTENANCE.de);
    await d.pause();
    await d.shot({
      slug: '03-admin-form',
      title: 'Admin → Announcements: a new announcement',
      description:
        'Admin → Announcements: choose Maintenance or Info, write the text in English and German, choose who sees it and until when.'
    });
    await d.click(form.getByRole('button', { name: t('admin.announcements.publish') }));
    await expect(page.getByTestId('announcements-table')).toContainText(
      MAINTENANCE[look.language === 'de' ? 'de' : 'en']
    );
    await d.pause();
    await d.shot({
      slug: '04-admin-table',
      title: 'Admin → Announcements: the list',
      description:
        'The list shows each announcement with its kind, audience and time, and how many people read or hid it, from 5 people on.'
    });

    // 4 · Everyone sees it as a banner until they hide it.
    await d.step(4, 'Everyone sees the maintenance banner');
    await page.goto('/apps');
    const banner = page.getByTestId('maintenance-banner');
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await d.point(banner);
    await d.pause();
    await d.shot({
      slug: '05-banner',
      title: 'The maintenance banner',
      description:
        'A maintenance announcement shows as a banner above every page until the person hides it.'
    });
  }
});
