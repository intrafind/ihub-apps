// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { DEMO_ADMIN, DEMO_USER } from '../config/demo-credentials.mjs';

/**
 * The sign-in page of a new installation with the demo accounts listed
 * (`localAuth.showDemoAccounts`, on by default). It shows each account with
 * the password this installation got on first start: generated, or preset by
 * `IHUB_DEMO_*` as on the test server.
 *
 * The texts come from the auth gate (client/src/auth-gate/i18n.js), which the
 * shared translations do not hold.
 */

const HEADINGS = {
  en: 'Demo accounts for this installation:',
  de: 'Demo-Konten dieser Installation:'
};

defineWalkthrough({
  name: 'demo-accounts-sign-in',
  title: "Sign-in: the demo accounts with this installation's passwords",
  looks: ['de'],
  video: false,
  user: null,
  journey: async ({ page, d, look }) => {
    await page.goto('/login');
    const demo = page.locator('.ag-demo');
    await expect(demo).toContainText(HEADINGS[look.language]);
    await expect(demo).toContainText(`${DEMO_ADMIN.username} / ${DEMO_ADMIN.password}`);
    await expect(demo).toContainText(`${DEMO_USER.username} / ${DEMO_USER.password}`);

    await d.step(1, 'The sign-in page shows the demo accounts with their passwords');
    await d.pause();
    await d.shot({
      slug: '01-sign-in',
      title: 'Sign-in page with the demo accounts',
      description:
        'The demo accounts admin and user are listed with the passwords this installation got on first start. Every installation has its own; a changed password is no longer shown.'
    });
  }
});
