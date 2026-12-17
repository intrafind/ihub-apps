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
import { getDemoCredentialsForLogin } from './demoAccountPasswords.js';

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
 * Whether the admin should be warned, while local sign-in is on:
 *
 * - `accounts`: demo accounts that still have the password older versions
 *   shipped (public, the same on every installation);
 * - `shownAccounts`: demo accounts whose password the login page shows,
 *   because `showDemoAccounts` lists them (on unless set to false) and their
 *   password is still the one this installation generated or was given.
 *
 * Either way anyone who can open the login page can sign in with them.
 *
 * @param {object} [localAuthConfig] - `platform.localAuth`
 * @param {Record<string, string>} [fingerprints] - By account id (tests pass their own)
 * @param {object} [options]
 * @param {(config: object) => Promise<{username: string}[]>} [options.loginCredentials]
 *   - What the login page shows (tests pass their own)
 * @returns {Promise<{showDemoAccounts: boolean, accounts: string[], shownAccounts: string[], warn: boolean}>}
 */
export async function getDemoAccountStatus(
  localAuthConfig = {},
  fingerprints = LEGACY_DEMO_HASH_FINGERPRINTS,
  { loginCredentials = getDemoCredentialsForLogin } = {}
) {
  const enabled = localAuthConfig.enabled === true;
  const showDemoAccounts = enabled && localAuthConfig.showDemoAccounts !== false;
  const accounts = demoAccountsWithShippedPassword(localAuthConfig, fingerprints);
  const shownAccounts = showDemoAccounts
    ? (await loginCredentials(localAuthConfig)).map(({ username }) => username)
    : [];
  return {
    showDemoAccounts,
    accounts,
    shownAccounts,
    warn: enabled && (accounts.length > 0 || shownAccounts.length > 0)
  };
}
