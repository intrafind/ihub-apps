// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Gives the demo accounts of a new installation a password of their own.
 *
 * server/defaults ships the local accounts `admin` and `user` without a
 * password, so no password is the same on two installations and none is
 * written in the code, the shipped configuration or the client. On the start
 * that finds such an account without a password, this module sets one:
 *
 * - the value of `IHUB_DEMO_ADMIN_PASSWORD` / `IHUB_DEMO_USER_PASSWORD` when
 *   the operator set it (Docker, CI and test servers), or
 * - a random one, written to `contents/demo-credentials.txt` (readable by the
 *   server's own user only), so the operator can sign in the first time.
 *
 * The log names the accounts and the file, never a password. An account that
 * has a password is never touched, so this runs on every start and acts once.
 *
 * While the login page lists the demo accounts (`localAuth.showDemoAccounts`),
 * it also shows these passwords ({@link getDemoCredentialsForLogin}), each only
 * as long as it still signs in: once an admin changes it, it is no longer shown.
 *
 * Like the rest of the initial setup it reads and writes the files directly:
 * it runs inside `prepareContents()`, before any storage provider exists.
 *
 * @module utils/demoAccountPasswords
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { readFileSync } from 'node:fs';
import { atomicWriteFile, atomicWriteJSON } from './atomicWrite.js';
import { getContentsPath, localUsersFile } from './contentsPath.js';
import { loadUsers } from './userManager.js';
import { getRootDir } from '../pathUtils.js';
import logger from './logger.js';

/** The demo accounts server/defaults ships, and the variable that presets each password. */
export const DEMO_ACCOUNTS = Object.freeze([
  Object.freeze({ id: 'user_demo_admin', username: 'admin', envVar: 'IHUB_DEMO_ADMIN_PASSWORD' }),
  Object.freeze({ id: 'user_demo_user', username: 'user', envVar: 'IHUB_DEMO_USER_PASSWORD' })
]);

/** Where generated passwords are written, relative to the contents directory. */
export const DEMO_CREDENTIALS_FILE = 'demo-credentials.txt';

/** Bytes of randomness in a generated password (24 characters of base64url). */
const PASSWORD_BYTES = 18;

/**
 * A new random password: 144 bits, URL-safe characters only, so it can be
 * copied from the file and typed or pasted without quoting.
 * @returns {string}
 */
export function generateDemoPassword() {
  return crypto.randomBytes(PASSWORD_BYTES).toString('base64url');
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * The text of the credentials file.
 * @param {{username: string, password: string}[]} generated
 * @param {string} now - ISO time
 * @returns {string}
 */
function credentialsFileText(generated, now) {
  return [
    'iHub Apps generated these passwords for the demo accounts on first start.',
    `Created: ${now}`,
    '',
    ...generated.map(({ username, password }) => `${username}: ${password}`),
    '',
    'While the login page lists the demo accounts, it shows these passwords too.',
    'A password changed under Admin > Users is no longer shown.',
    ''
  ].join('\n');
}

/**
 * Set a password for each shipped demo account in `config/users.json` that has
 * none. Does nothing when the file or the accounts are missing.
 *
 * @param {object} [options]
 * @param {string} [options.contentsPath] - The contents directory
 * @param {Record<string, string|undefined>} [options.env] - Where preset passwords come from
 * @param {number} [options.saltRounds] - bcrypt cost (lower only in tests)
 * @param {string} [options.rootDir] - Installation root, against which a relative
 *   `localAuth.usersFile` is read
 * @param {(file: string, data: object) => Promise<void>} [options.writeUsers] - Writes the
 *   users file (tests pass one that fails)
 * @returns {Promise<{generated: string[], preset: string[]}>} usernames that got a password
 */
export async function ensureDemoAccountPasswords({
  contentsPath = getContentsPath(),
  env = process.env,
  saltRounds = 12,
  rootDir = getRootDir(),
  writeUsers = atomicWriteJSON
} = {}) {
  // The file local sign-in reads (contentsPath.localUsersFile): the configured
  // `localAuth.usersFile`, relative to the installation root, or the default.
  const platform = await readJson(path.join(contentsPath, 'config', 'platform.json'));
  const configured = platform?.localAuth?.usersFile;
  const usersFile =
    typeof configured === 'string' && configured
      ? path.resolve(rootDir, configured)
      : path.join(contentsPath, 'config', 'users.json');
  const usersConfig = await readJson(usersFile);
  const users = usersConfig?.users;
  const result = { generated: [], preset: [] };
  if (!users || typeof users !== 'object') return result;

  const now = new Date().toISOString();
  const generated = [];
  for (const { id, username, envVar } of DEMO_ACCOUNTS) {
    const user = users[id];
    if (!user || user.passwordHash) continue;

    const presetPassword = typeof env[envVar] === 'string' ? env[envVar] : '';
    const password = presetPassword || generateDemoPassword();
    // Hashed the way local sign-in checks it (middleware/localAuth.js).
    user.passwordHash = await bcrypt.hash(`${id}:${password}`, saltRounds);
    user.updatedAt = now;

    if (presetPassword) {
      result.preset.push(user.username || username);
    } else {
      generated.push({ username: user.username || username, password });
      result.generated.push(user.username || username);
    }
  }
  if (!result.generated.length && !result.preset.length) return result;

  // The file first: a password that only the hash knows would lock the operator out.
  if (generated.length) {
    const credentialsFile = path.join(contentsPath, DEMO_CREDENTIALS_FILE);
    await atomicWriteFile(credentialsFile, credentialsFileText(generated, now), {
      encoding: 'utf8',
      mode: 0o600
    });
  }
  try {
    await writeUsers(usersFile, usersConfig);
  } catch (error) {
    // Without the hashes the file would list passwords that do not sign in.
    if (generated.length) {
      await fs.rm(path.join(contentsPath, DEMO_CREDENTIALS_FILE), { force: true });
    }
    throw error;
  }

  if (result.generated.length) {
    logger.warn('Generated passwords for the demo accounts', {
      component: 'Setup',
      accounts: result.generated,
      file: path.join(contentsPath, DEMO_CREDENTIALS_FILE),
      hint: 'The login page shows them while it lists the demo accounts; change them under Admin > Users'
    });
  }
  if (result.preset.length) {
    logger.info('Set the demo account passwords from the environment', {
      component: 'Setup',
      accounts: result.preset
    });
  }
  return result;
}

/**
 * The passwords in the credentials file, by username.
 * @param {string} contentsPath
 * @returns {Map<string, string>}
 */
function readCredentialsFile(contentsPath) {
  const passwords = new Map();
  let text;
  try {
    text = readFileSync(path.join(contentsPath, DEMO_CREDENTIALS_FILE), 'utf8');
  } catch {
    return passwords;
  }
  for (const line of text.split('\n')) {
    const match = /^([A-Za-z0-9_.-]+): (\S+)$/.exec(line.trim());
    if (match) passwords.set(match[1], match[2]);
  }
  return passwords;
}

/** Whether a password matches a stored hash, by account, hash and password. Bounded. */
const matchCache = new Map();
const MATCH_CACHE_LIMIT = 32;

async function stillSignsIn(id, passwordHash, password, compare) {
  const key = `${id}\0${passwordHash}\0${password}`;
  if (matchCache.has(key)) return matchCache.get(key);
  const matches = await compare(`${id}:${password}`, passwordHash);
  if (matchCache.size >= MATCH_CACHE_LIMIT) matchCache.clear();
  matchCache.set(key, matches);
  return matches;
}

/**
 * The demo accounts the login page may show with their password: the active
 * demo accounts whose password is still the one generated on first start (in
 * the credentials file) or preset by `IHUB_DEMO_*`. A password an admin has
 * changed is not shown, nor is one that is no longer known.
 *
 * Checking a password costs a bcrypt comparison; the result is kept per stored
 * hash, so a changed password is checked again.
 *
 * @param {object} [localAuthConfig] - `platform.localAuth`
 * @param {object} [options]
 * @param {string} [options.contentsPath] - The contents directory
 * @param {Record<string, string|undefined>} [options.env] - Where preset passwords come from
 * @param {object} [options.usersConfig] - The users file's content (tests pass their own)
 * @param {(plain: string, hash: string) => Promise<boolean>} [options.compare]
 * @returns {Promise<{username: string, password: string}[]>}
 */
export async function getDemoCredentialsForLogin(
  localAuthConfig = {},
  {
    contentsPath = getContentsPath(),
    env = process.env,
    usersConfig,
    compare = bcrypt.compare
  } = {}
) {
  const users = (usersConfig || loadUsers(localUsersFile(localAuthConfig)))?.users || {};
  const filePasswords = readCredentialsFile(contentsPath);
  const shown = [];
  for (const { id, username, envVar } of DEMO_ACCOUNTS) {
    const user = users[id];
    if (!user || user.active === false || typeof user.passwordHash !== 'string') continue;
    const name = user.username || username;
    const candidates = [filePasswords.get(name), env[envVar]].filter(
      value => typeof value === 'string' && value
    );
    for (const password of candidates) {
      if (await stillSignsIn(id, user.passwordHash, password, compare)) {
        shown.push({ username: name, password });
        break;
      }
    }
  }
  return shown;
}
