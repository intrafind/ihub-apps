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
 * - a random one, written to `contents/demo-credentials.txt` (mode 0600: the
 *   server's own user only; Windows ignores it and applies the folder's ACL),
 *   so the operator can sign in the first time.
 *
 * The log names the accounts and the file, never a password. An account that
 * has a password, or is deactivated, is never touched, so this runs on every
 * start and acts once. An admin who removes a password by hand gets a new one
 * on the next start.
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
import { readFileSync, statSync } from 'node:fs';
import { atomicWriteFile, atomicWriteJSON } from './atomicWrite.js';
import { getContentsPath, localUsersFile } from './contentsPath.js';
import { loadUsers } from './userManager.js';
import { getRootDir } from '../pathUtils.js';
import { applyIhubEnvOverrides } from './configOverrides.js';
import { resolveEnvVarsInObject } from './envVars.js';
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
 * The text of the credentials file. Each line names the account by the
 * username it ships with, which stays the key when an admin renames it.
 * @param {Map<string, string>} passwords - By shipped username
 * @param {string} now - ISO time
 * @returns {string}
 */
function credentialsFileText(passwords, now) {
  return [
    'iHub Apps generated these passwords for the demo accounts on first start.',
    `Updated: ${now}`,
    '',
    ...DEMO_ACCOUNTS.filter(({ username }) => passwords.has(username)).map(
      ({ username }) => `${username}: ${passwords.get(username)}`
    ),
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
  // Resolved as the config cache resolves it: `${VAR}` placeholders and the
  // IHUB_PLATFORM__* overrides, which this start runs before.
  const rawPlatform = await readJson(path.join(contentsPath, 'config', 'platform.json'));
  const platform = rawPlatform
    ? applyIhubEnvOverrides('config/platform.json', resolveEnvVarsInObject(rawPlatform))
    : null;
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
    // A deactivated account stays without a password: nobody signs in with it.
    if (!user || user.passwordHash || user.active === false) continue;

    const presetPassword = typeof env[envVar] === 'string' ? env[envVar] : '';
    const password = presetPassword || generateDemoPassword();
    // Hashed the way local sign-in checks it (middleware/localAuth.js).
    user.passwordHash = await bcrypt.hash(`${id}:${password}`, saltRounds);
    user.updatedAt = now;

    if (presetPassword) {
      result.preset.push(user.username || username);
    } else {
      generated.push({ username, password });
      result.generated.push(user.username || username);
    }
  }
  if (!result.generated.length && !result.preset.length) return result;

  // The file first: a password that only the hash knows would lock the operator out.
  // Entries of the other account are kept, so a start that sets only one
  // password does not lose the other.
  const credentialsFile = path.join(contentsPath, DEMO_CREDENTIALS_FILE);
  let previousText = null;
  if (generated.length) {
    previousText = await fs.readFile(credentialsFile, 'utf8').catch(() => null);
    const passwords = parseCredentials(previousText || '');
    for (const { username, password } of generated) passwords.set(username, password);
    await atomicWriteFile(credentialsFile, credentialsFileText(passwords, now), {
      encoding: 'utf8',
      mode: 0o600
    });
  }
  try {
    await writeUsers(usersFile, usersConfig);
  } catch (error) {
    // Without the hashes the file would list passwords that do not sign in.
    if (generated.length) {
      if (previousText === null) await fs.rm(credentialsFile, { force: true });
      else await atomicWriteFile(credentialsFile, previousText, { encoding: 'utf8', mode: 0o600 });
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
 * The passwords a credentials file text lists, by shipped username.
 * @param {string} text
 * @returns {Map<string, string>}
 */
function parseCredentials(text) {
  const known = new Set(DEMO_ACCOUNTS.map(({ username }) => username));
  const passwords = new Map();
  for (const line of text.split('\n')) {
    const match = /^([^:\s]+): (\S+)$/.exec(line.trim());
    if (match && known.has(match[1])) passwords.set(match[1], match[2]);
  }
  return passwords;
}

/** The credentials file, read again only when it changed. */
let fileCache = { file: null, mtimeMs: null, passwords: new Map() };

function readCredentialsFile(contentsPath) {
  const file = path.join(contentsPath, DEMO_CREDENTIALS_FILE);
  let mtimeMs;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return new Map();
  }
  if (fileCache.file !== file || fileCache.mtimeMs !== mtimeMs) {
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      return new Map();
    }
    fileCache = { file, mtimeMs, passwords: parseCredentials(text) };
  }
  return fileCache.passwords;
}

/**
 * Whether a password matches a stored hash, by account, stored hash and where
 * the password came from (the file or the environment). Holds the comparison
 * while it runs, so requests that arrive together share one bcrypt run; a
 * different password from the same place is compared anew. Bounded.
 */
const matchCache = new Map();
const MATCH_CACHE_LIMIT = 32;

function stillSignsIn(id, passwordHash, source, password, compare) {
  const key = `${id}\0${source}\0${passwordHash}`;
  const cached = matchCache.get(key);
  if (cached && cached.password === password) return cached.pending;
  if (!cached && matchCache.size >= MATCH_CACHE_LIMIT) matchCache.clear();
  const pending = Promise.resolve(compare(`${id}:${password}`, passwordHash)).catch(error => {
    if (matchCache.get(key)?.pending === pending) matchCache.delete(key);
    throw error;
  });
  matchCache.set(key, { password, pending });
  return pending;
}

/**
 * The demo accounts the login page may show with their password: the active
 * demo accounts whose password is still the one generated on first start (in
 * the credentials file) or preset by `IHUB_DEMO_*`. A password an admin has
 * changed is not shown, nor is one that is no longer known. An account an
 * admin renamed is shown under its new name.
 *
 * Checking a password costs a bcrypt comparison; the result is kept per stored
 * hash, so only a changed password is checked again.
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
    const candidates = [
      ['file', filePasswords.get(username)],
      ['env', env[envVar]]
    ].filter(([, value]) => typeof value === 'string' && value);
    for (const [source, password] of candidates) {
      if (await stillSignsIn(id, user.passwordHash, source, password, compare)) {
        shown.push({ username: user.username || username, password });
        break;
      }
    }
  }
  return shown;
}
