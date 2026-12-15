// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { ADMIN, defineWalkthrough } from './kit.js';

/**
 * Local users change their own password. The admin turns on "Users can change
 * their own password" under Admin → Authentication → Local Authentication
 * (`localAuth.allowPasswordChange`, off by default). A user signed in with a
 * local account then finds "Change password" in the account menu, which opens
 * Settings → Password (`/settings/password`).
 *
 * The journey plays as the local admin, who is a local user too. The cleanup
 * sets the admin's password back to the shipped one and turns the setting off,
 * so every look starts from a fresh install's state.
 */

const NEW_PASSWORD = 'walkthrough-new-password';

/** Scroll an element to the middle of the viewport, so its label and help are on screen. */
const centre = locator => locator.evaluate(el => el.scrollIntoView({ block: 'center' }));

defineWalkthrough({
  name: 'local-password-change',
  title: 'Authentication: local users change their own password',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    // The context's session is the one the change renewed, so it is still signed in.
    const list = await request.get('/api/admin/auth/users');
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (list.status() === 401) return;
    if (!list.ok()) throw new Error(`Listing the users failed: HTTP ${list.status()}`);
    const body = await list.json();
    const users = Object.values(body.users ?? {});
    const admin = users.find(u => u.username === ADMIN.username);
    if (!admin) throw new Error('The admin account was not found');
    const reset = await request.put(`/api/admin/auth/users/${admin.id}`, {
      data: { password: ADMIN.password }
    });
    if (!reset.ok()) throw new Error(`Resetting the password failed: HTTP ${reset.status()}`);
    const off = await request.patch('/api/admin/configs/platform', {
      data: { localAuth: { allowPasswordChange: false } }
    });
    if (!off.ok()) throw new Error(`Turning the setting off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t, look }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    // 1 · Admin → Authentication: the new option of local authentication, off.
    await page.goto('/admin/auth');
    const option = page.getByRole('checkbox', {
      name: t('admin.auth.local.allowPasswordChange')
    });
    await expect(option).toBeVisible();
    await expect(option).not.toBeChecked();
    await d.step(1, 'Let local users change their own password');
    await centre(option);
    await d.click(option);
    await expect(option).toBeChecked();
    await d.pause();
    await d.shot({
      slug: '01-admin-option',
      title: 'The option under Local Authentication',
      description:
        'Admin → Authentication → Local Authentication has "Users can change their own password", off by default. Its help says what a change does.'
    });
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect(page.getByText(t('admin.auth.saved'))).toBeVisible();

    // 2 · The account menu of a local user has "Change password".
    await page.goto('/');
    // The start page re-renders while its apps and status load; open the menu after that.
    await page.waitForLoadState('networkidle');
    await d.step(2, 'Open "Change password" in the account menu');
    let menuScope = page;
    if (look.isMobile) {
      // On a phone the sidebar is a drawer behind the menu button.
      await d.click(page.getByRole('button', { name: t('sidebar.openMenu') }));
      menuScope = page.getByRole('dialog', { name: t('sidebar.navigation') });
      await expect(menuScope).toBeVisible();
    }
    const account = menuScope
      .getByRole('button', { name: new RegExp(`^${t('auth.userMenu')}`) })
      .filter({ visible: true })
      .first();
    await d.click(account);
    const menu = page.getByRole('menu', { name: t('auth.userMenu') });
    const item = menu.getByRole('menuitem', { name: t('auth.menu.changePassword') });
    await expect(item).toBeVisible();
    await d.point(item);
    await d.pause();
    await d.shot({
      slug: '02-account-menu',
      title: 'Change password in the account menu',
      description:
        'Users who signed in with a local account find "Change password" in the account menu while the option is on.'
    });

    // 3 · The form: current password, new password twice.
    await d.click(item);
    await expect(page).toHaveURL(/\/settings\/password$/);
    await d.step(3, 'Enter the current password and the new one twice');
    await d.type(page.getByLabel(t('passwordChange.current'), { exact: true }), ADMIN.password);
    await d.type(page.getByLabel(t('passwordChange.new'), { exact: true }), NEW_PASSWORD);
    await d.type(page.getByLabel(t('passwordChange.confirm'), { exact: true }), NEW_PASSWORD);
    await d.pause();
    await d.shot({
      slug: '03-form',
      title: 'Settings → Password',
      description:
        'The page asks for the current password and the new one twice, and says that the change signs you out on all other devices.'
    });

    // 4 · Changed: this session goes on, the others ended.
    await d.step(4, 'Change the password');
    await d.click(page.getByRole('button', { name: t('passwordChange.submit'), exact: true }));
    await expect(
      page.getByRole('status').filter({ hasText: t('passwordChange.done') })
    ).toBeVisible();
    // Still signed in here: the server set a new session cookie.
    const status = await page.request.get('/api/auth/status');
    expect((await status.json()).authenticated, 'still signed in').toBe(true);
    await d.pause();
    await d.shot({
      slug: '04-done',
      title: 'Password changed',
      description:
        'The password is changed. You stay signed in on this device and are signed out on all other devices.'
    });
  }
});
