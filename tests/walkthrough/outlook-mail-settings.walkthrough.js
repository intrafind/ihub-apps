// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin finds Outlook Mail in the catalog of Admin → Integrations, and sees
 * an installation of it with a shared mailbox and the calendar switched on: its settings and its tile. The
 * installation and its client secret are stored over the API. No call goes to
 * Microsoft.
 */

const ID = 'outlook-mail';
const MAILBOX = 'support@example.com';
const BASE = '/api/admin/integrations/installed';
const CREDENTIALS = '/api/admin/credentials';
const SECRET = {
  id: 'outlook-mail-client-secret',
  name: 'Outlook Mail client secret',
  type: 'secret',
  value: 'e2e-not-a-real-secret'
};

defineWalkthrough({
  name: 'outlook-mail-settings',
  title: 'Connect Outlook mail with a shared mailbox',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    for (const url of [`${BASE}/${ID}`, `${CREDENTIALS}/${SECRET.id}`]) {
      const response = await request.delete(url);
      if (!response.ok() && response.status() !== 404) {
        throw new Error(`Cleaning up ${url} failed: HTTP ${response.status()}`);
      }
    }
  },
  journey: async ({ page, d, t }) => {
    // 1 · The definition is in the catalog.
    await page.goto('/admin/integrations?tab=catalog');
    const card = page.getByTestId('catalog-card').filter({ hasText: /Outlook.Mail/ });
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'Outlook Mail in the catalog');
    await d.point(card);
    await d.shot({
      slug: '01-catalog',
      title: 'Outlook Mail in the catalog',
      description: 'Admin → Integrations → Catalog offers Outlook Mail.'
    });

    const secret = await page.request.post(CREDENTIALS, { data: SECRET });
    expect(secret.ok(), `credential: HTTP ${secret.status()} ${await secret.text()}`).toBe(true);
    const created = await page.request.post(BASE, {
      data: {
        id: ID,
        definition: 'com.intrafind/outlook-mail',
        enabled: true,
        values: {
          tenantId: '00000000-1111-2222-3333-444444444444',
          clientId: '55555555-6666-7777-8888-999999999999',
          clientSecretRef: SECRET.id,
          sharedMailboxes: []
        },
        auth: { mode: 'oauth-user' }
      }
    });
    expect(created.ok(), `install: HTTP ${created.status()} ${await created.text()}`).toBe(true);

    // 2 · List a shared mailbox and save.
    await page.goto(`/admin/integrations/${ID}?tab=settings`);
    const mailboxes = page.getByRole('textbox', {
      name: /^(Shared mailboxes|Freigegebene Postfächer)/
    });
    await expect(mailboxes).toBeVisible({ timeout: 20_000 });
    await mailboxes.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(2, 'List the shared mailboxes');
    await d.type(mailboxes, MAILBOX);
    await d.pause();
    await d.shot({
      slug: '02-settings',
      title: 'Settings with a shared mailbox',
      description:
        'The settings say whether people may use their own mailbox, list the shared mailboxes, and switch categories and drafts on or off.'
    });

    // 3 · Switch the calendar on.
    const calendar = page.getByRole('checkbox', {
      name: /^(Read people's own calendars|Eigene Kalender lesen)/
    });
    await calendar.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(3, "Allow reading people's own calendars");
    await d.click(calendar);
    await expect(calendar).toBeChecked();
    await d.pause();
    await d.shot({
      slug: '03-calendar',
      title: 'The calendar switch',
      description:
        "Off by default. Switched on, apps can read each person's own calendar; the hint names the permission to add."
    });
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect
      .poll(async () => {
        const body = await (await page.request.get(`${BASE}/${ID}`)).json();
        const { sharedMailboxes, calendar: on } = body.instance?.values || {};
        return { sharedMailboxes, calendar: on };
      })
      .toEqual({ sharedMailboxes: [MAILBOX], calendar: true });

    // 4 · The tile names the mailboxes.
    await page.goto('/admin/integrations');
    const tile = page.getByText(MAILBOX).first();
    await expect(tile).toBeVisible({ timeout: 20_000 });
    await tile.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(4, 'The installed integration');
    await d.point(tile);
    await d.shot({
      slug: '04-installed',
      title: 'The installed integration',
      description:
        'The tile shows the shared mailbox, whether calendars are read, the tenant and whether the secret is set.'
    });
  }
});
