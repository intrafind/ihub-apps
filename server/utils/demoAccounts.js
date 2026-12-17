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
 * The check compares a SHA-256 fingerprint of the stored hash with the
 * fingerprint of the hash that was shipped, so neither the password nor its
 * hash is written here. A password that was set again to the same
 * value has a new salt and is no longer recognized; that is the price of not
 * keeping the password in the code.
 *
 * @module utils/demoAccounts
 */
import crypto from 'node:crypto';
import { loadUsers } from './userManager.js';
import { localUsersFile } from './contentsPath.js';

/**
 * SHA-256 fingerprints of the password hashes older versions of server/defaults
 * shipped, by account id. A fingerprint identifies the shipped hash without
 * keeping the hash itself in the code.
 */
export const LEGACY_DEMO_HASH_FINGERPRINTS = Object.freeze({
  user_demo_admin: '57b33e6a080b4e7919468367ea907c4d2a146c7255616cb41b3c0709e224feb2',
  user_demo_user: '239377c5995688d27f47ef2bb0c27c0876ec929d219d28e69b254c61625a4875'
});

/**
 * The fingerprint of a stored password hash, as {@link LEGACY_DEMO_HASH_FINGERPRINTS} holds it.
 * @param {string} passwordHash
 * @returns {string}
 */
export function passwordHashFingerprint(passwordHash) {
  return crypto.createHash('sha256').update(passwordHash).digest('hex');
}

/**
 * Usernames of the active demo accounts that still have the shipped password.
 *
 * @param {object} [localAuthConfig] - `platform.localAuth`
 * @param {Record<string, string>} [fingerprints] - By account id (tests pass their own)
 * @returns {string[]}
 */
export function demoAccountsWithShippedPassword(
  localAuthConfig,
  fingerprints = LEGACY_DEMO_HASH_FINGERPRINTS
) {
  const users = loadUsers(localUsersFile(localAuthConfig)).users || {};
  return Object.entries(fingerprints)
    .map(([id, fingerprint]) => ({ user: users[id], fingerprint }))
    .filter(
      ({ user, fingerprint }) =>
        user?.username &&
        user.active !== false &&
        typeof user.passwordHash === 'string' &&
        passwordHashFingerprint(user.passwordHash) === fingerprint
    )
    .map(({ user }) => user.username);
}

/**
 * Whether the admin should be warned: local sign-in is on and at least one
 * demo account still has the shipped password. `showDemoAccounts` says whether
 * the login page lists the demo accounts (on unless set to false).
 *
 * @param {object} [localAuthConfig] - `platform.localAuth`
 * @param {Record<string, string>} [fingerprints] - By account id (tests pass their own)
 * @returns {Promise<{showDemoAccounts: boolean, accounts: string[], warn: boolean}>}
 */
export async function getDemoAccountStatus(
  localAuthConfig = {},
  fingerprints = LEGACY_DEMO_HASH_FINGERPRINTS
) {
  const enabled = localAuthConfig.enabled === true;
  const showDemoAccounts = enabled && localAuthConfig.showDemoAccounts !== false;
  const accounts = demoAccountsWithShippedPassword(localAuthConfig, fingerprints);
  return { showDemoAccounts, accounts, warn: enabled && accounts.length > 0 };
}
