// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The sign-in page of a new installation with the demo accounts listed
 * (`localAuth.showDemoAccounts`, on by default). It names the accounts but no
 * password: each installation generates its own on first start and writes
 * them to `demo-credentials.txt` in the contents folder.
 *
 * The texts come from the auth gate (client/src/auth-gate/i18n.js), which the
 * shared translations do not hold.
 */

const TEXTS = {
  en: {
    accounts: 'Demo accounts: admin, user',
    passwords: 'Find them in demo-credentials.txt'
  },
  de: {
    accounts: 'Demo-Konten: admin, user',
    passwords: 'Sie stehen in demo-credentials.txt'
  }
};

defineWalkthrough({
  name: 'demo-accounts-sign-in',
  title: 'Sign-in: the demo accounts are listed without a password',
  looks: ['de'],
  video: false,
  user: null,
  journey: async ({ page, d, look }) => {
    const texts = TEXTS[look.language];

    await page.goto('/login');
    const demo = page.locator('.ag-demo');
    await expect(demo).toContainText(texts.accounts);
    await expect(demo).toContainText(texts.passwords);
    await expect(demo).not.toContainText('/');

    await d.step(1, 'The sign-in page names the demo accounts, not their passwords');
    await d.pause();
    await d.shot({
      slug: '01-sign-in',
      title: 'Sign-in page with the demo accounts',
      description:
        'The demo accounts admin and user are listed. Their passwords are not shown: the server generated them on first start and wrote them to demo-credentials.txt.'
    });
  }
});
