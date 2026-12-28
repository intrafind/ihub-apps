// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The shorter sidebar: "All" beside Apps and Recents opens the full lists, the
 * links an administrator configured fold into "More links", and the collapsed
 * sidebar keeps the account button in the window with every feature on.
 *
 * The cleanup switches the preview features off again.
 */

// Activity follows Workflows; a value of its own would outlive this journey.
const FEATURES = ['workflows', 'agents', 'notifications', 'userProjects', 'userApps'];
const features = on => Object.fromEntries(FEATURES.map(id => [id, on]));

defineWalkthrough({
  name: 'short-sidebar',
  title: 'A shorter sidebar',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', { data: features(false) });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
    if (!off.ok()) throw new Error(`Switching the features off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t, look }) => {
    const phone = look.id === 'phone';
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', { data: features(true) });
    expect(on.ok(), 'switch the features on').toBe(true);

    // 1 · The sidebar.
    await page.goto('/apps');
    if (phone) await page.getByRole('button', { name: t('sidebar.openMenu') }).click();
    const allApps = page.getByTestId('sidebar-all-apps');
    await expect(allApps).toBeVisible();
    await expect(page.getByTestId('sidebar-all-chats')).toBeVisible();
    await d.step(1, 'All apps and all chats open from the headings');
    await d.point(allApps);
    await d.pause();
    await d.shot({
      slug: '01-sidebar',
      title: 'The shorter sidebar',
      description:
        'With every feature on: "All" beside Apps and beside Recents opens the full list, and the links of the administrator are folded into "More links".'
    });

    // 2 · More links.
    await d.step(2, 'Open More links');
    const more = page.getByTestId('sidebar-more-links');
    await d.click(more);
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('link', { name: 'FAQ', exact: true }).first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-more-links',
      title: 'More links, open',
      description: 'FAQ, Documentation and GitHub are one click away.'
    });
    if (phone) return;

    // 3 · Collapsed.
    await d.step(3, 'Collapse the sidebar');
    await d.click(page.getByRole('button', { name: t('sidebar.collapse') }));
    const rail = page.getByTestId('sidebar-rail-nav');
    await expect(rail).toBeVisible();
    const account = page.locator('[data-f6-region="sidebar"] button').last();
    const box = await account.boundingBox();
    expect(box.y + box.height, 'the account button is in the window').toBeLessThanOrEqual(
      look.viewport.height
    );
    await d.pause();
    await d.shot({
      slug: '03-collapsed',
      title: 'The collapsed sidebar',
      description:
        'The icons scroll when they do not fit, and the language, theme and account buttons stay at the bottom.'
    });
  }
});
