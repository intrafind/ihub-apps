// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a demo account still has the password older versions shipped with.
 *
 * Older versions of server/defaults shipped the local accounts `admin` and `user`
 * with one password for every installation, and the login page printed it.
 * New installations get passwords of their own instead
 * (utils/demoAccountPasswords.js), but an installation created before keeps the
 * old one until an admin changes it, and that password is public.
 *
 * The check compares the stored hash with the exact hash that was shipped, so
 * no password is written here. A password that was set again to the same
 * value has a new salt and is no longer recognized; that is the price of not
 * keeping the password in the code.
 *
 * @module utils/demoAccounts
 */
import { loadUsers } from './userManager.js';
import { localUsersFile } from './contentsPath.js';

/** The password hashes older versions of server/defaults shipped, by account id. */
export const LEGACY_DEMO_PASSWORD_HASHES = Object.freeze({
  user_demo_admin: '$2b$12$CNq/zTdIoQm34eFbjlMXYO0hBvHaXZNd8p2gYAT5FKISGDbQ8ipHm',
  user_demo_user: '$2b$12$vIxSlOJ3nGH/nv2treLpLeBjimsCuHI3JlztLIc2Yv41VtZKCBhJG'
});

/**
 * Usernames of the active demo accounts that still have the shipped password.
 *
 * @param {object} [localAuthConfig] - `platform.localAuth`
 * @returns {string[]}
 */
export function demoAccountsWithShippedPassword(localAuthConfig) {
  const users = loadUsers(localUsersFile(localAuthConfig)).users || {};
  return Object.entries(LEGACY_DEMO_PASSWORD_HASHES)
    .map(([id]) => users[id])
    .filter(
      user =>
        user &&
        user.active !== false &&
        user.passwordHash === LEGACY_DEMO_PASSWORD_HASHES[user.id] &&
        user.username
    )
    .map(user => user.username);
}

/**
 * Whether the admin should be warned: local sign-in is on and at least one
 * demo account still has the shipped password. `showDemoAccounts` says whether
 * the login page lists the demo accounts (on unless set to false).
 *
 * @param {object} [localAuthConfig] - `platform.localAuth`
 * @returns {Promise<{showDemoAccounts: boolean, accounts: string[], warn: boolean}>}
 */
export async function getDemoAccountStatus(localAuthConfig = {}) {
  const enabled = localAuthConfig.enabled === true;
  const showDemoAccounts = enabled && localAuthConfig.showDemoAccounts !== false;
  const accounts = demoAccountsWithShippedPassword(localAuthConfig);
  return { showDemoAccounts, accounts, warn: enabled && accounts.length > 0 };
}
