// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A new installation gives the shipped demo accounts passwords of their own
 * (utils/demoAccountPasswords.js): random ones written to a file only the
 * server can read, or the ones the environment presets. An account that has
 * a password is never touched.
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import {
  DEMO_CREDENTIALS_FILE,
  ensureDemoAccountPasswords,
  generateDemoPassword,
  getDemoCredentialsForLogin
} from '../utils/demoAccountPasswords.js';

const shippedUsersFile = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'defaults',
  'config',
  'users.json'
);

let contentsPath;
let usersFile;

beforeEach(async () => {
  contentsPath = await fs.mkdtemp(path.join(os.tmpdir(), 'demo-passwords-test-'));
  await fs.mkdir(path.join(contentsPath, 'config'));
  usersFile = path.join(contentsPath, 'config', 'users.json');
  await fs.copyFile(shippedUsersFile, usersFile);
});

afterEach(async () => {
  await fs.rm(contentsPath, { recursive: true, force: true });
});

const readUsers = async () => JSON.parse(await fs.readFile(usersFile, 'utf8')).users;
const run = (env = {}) => ensureDemoAccountPasswords({ contentsPath, env, saltRounds: 4 });

/** The passwords the credentials file lists, by username. */
async function readCredentialsFile() {
  const text = await fs.readFile(path.join(contentsPath, DEMO_CREDENTIALS_FILE), 'utf8');
  return Object.fromEntries(
    text
      .split('\n')
      .map(line => line.match(/^(admin|user): (\S+)$/))
      .filter(Boolean)
      .map(([, username, password]) => [username, password])
  );
}

const signsIn = (user, password) => bcrypt.compare(`${user.id}:${password}`, user.passwordHash);

describe('demo account passwords on first start', () => {
  test('gives a deactivated demo account no password', async () => {
    const config = JSON.parse(await fs.readFile(usersFile, 'utf8'));
    config.users.user_demo_user.active = false;
    await fs.writeFile(usersFile, JSON.stringify(config));
    expect(await run()).toEqual({ generated: ['admin'], preset: [] });
    expect((await readUsers()).user_demo_user.passwordHash).toBeUndefined();
  });

  test('provisions the users file an IHUB_PLATFORM__ override names', async () => {
    const customFile = path.join(contentsPath, 'custom-users.json');
    await fs.copyFile(shippedUsersFile, customFile);
    await fs.writeFile(
      path.join(contentsPath, 'config', 'platform.json'),
      JSON.stringify({ localAuth: { enabled: true } })
    );
    process.env.IHUB_PLATFORM__LOCAL_AUTH__USERS_FILE = customFile;
    try {
      await run();
    } finally {
      delete process.env.IHUB_PLATFORM__LOCAL_AUTH__USERS_FILE;
    }
    const custom = JSON.parse(await fs.readFile(customFile, 'utf8')).users;
    expect(custom.user_demo_admin.passwordHash).toEqual(expect.any(String));
    expect((await readUsers()).user_demo_admin.passwordHash).toBeUndefined();
  });

  test('generates a random password for each demo account and writes it to the file', async () => {
    expect(await run()).toEqual({ generated: ['admin', 'user'], preset: [] });

    const users = await readUsers();
    const passwords = await readCredentialsFile();
    expect(passwords.admin).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(passwords.user).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(passwords.admin).not.toBe(passwords.user);
    expect(await signsIn(users.user_demo_admin, passwords.admin)).toBe(true);
    expect(await signsIn(users.user_demo_user, passwords.user)).toBe(true);
  });

  test('makes the credentials file readable by the server user only', async () => {
    if (process.platform === 'win32') return;
    await run();
    const { mode } = await fs.stat(path.join(contentsPath, DEMO_CREDENTIALS_FILE));
    expect(mode & 0o777).toBe(0o600);
  });

  test('uses the passwords the environment presets and writes no file for them', async () => {
    const env = {
      IHUB_DEMO_ADMIN_PASSWORD: 'preset-admin',
      IHUB_DEMO_USER_PASSWORD: 'preset-user'
    };
    expect(await run(env)).toEqual({ generated: [], preset: ['admin', 'user'] });

    const users = await readUsers();
    expect(await signsIn(users.user_demo_admin, 'preset-admin')).toBe(true);
    expect(await signsIn(users.user_demo_user, 'preset-user')).toBe(true);
    await expect(fs.access(path.join(contentsPath, DEMO_CREDENTIALS_FILE))).rejects.toThrow();
  });

  test('writes only the generated passwords to the file when one is preset', async () => {
    await run({ IHUB_DEMO_ADMIN_PASSWORD: 'preset-admin' });
    expect(Object.keys(await readCredentialsFile())).toEqual(['user']);
  });

  test('leaves accounts that have a password alone, so a second start changes nothing', async () => {
    await run();
    const before = await readUsers();
    const file = await readCredentialsFile();

    expect(await run({ IHUB_DEMO_ADMIN_PASSWORD: 'too-late' })).toEqual({
      generated: [],
      preset: []
    });
    expect(await readUsers()).toEqual(before);
    expect(await readCredentialsFile()).toEqual(file);
  });

  test('does nothing without a users file or without the demo accounts', async () => {
    await fs.rm(usersFile);
    expect(await run()).toEqual({ generated: [], preset: [] });

    await fs.writeFile(usersFile, JSON.stringify({ users: {} }));
    expect(await run()).toEqual({ generated: [], preset: [] });
    await expect(fs.access(path.join(contentsPath, DEMO_CREDENTIALS_FILE))).rejects.toThrow();
  });

  test('provisions the users file localAuth.usersFile names', async () => {
    const custom = path.join(contentsPath, 'custom-users.json');
    await fs.rename(usersFile, custom);
    await fs.writeFile(
      path.join(contentsPath, 'config', 'platform.json'),
      JSON.stringify({ localAuth: { usersFile: custom } })
    );
    expect((await run()).generated).toEqual(['admin', 'user']);
    const users = JSON.parse(await fs.readFile(custom, 'utf8')).users;
    expect(await signsIn(users.user_demo_admin, (await readCredentialsFile()).admin)).toBe(true);
  });

  test('removes the credentials file again when the users file cannot be written', async () => {
    const writeUsers = async () => {
      throw new Error('disk full');
    };
    await expect(
      ensureDemoAccountPasswords({ contentsPath, env: {}, saltRounds: 4, writeUsers })
    ).rejects.toThrow('disk full');
    await expect(fs.access(path.join(contentsPath, DEMO_CREDENTIALS_FILE))).rejects.toThrow();
  });

  test('generates a different password every time', () => {
    const passwords = new Set(Array.from({ length: 50 }, generateDemoPassword));
    expect(passwords.size).toBe(50);
  });
});

describe('demo account passwords on the login page', () => {
  const shown = (env = {}) =>
    readUsers().then(users =>
      getDemoCredentialsForLogin({}, { contentsPath, env, usersConfig: { users } })
    );

  test('shows the generated passwords', async () => {
    await run();
    const file = await readCredentialsFile();
    expect(await shown()).toEqual([
      { username: 'admin', password: file.admin },
      { username: 'user', password: file.user }
    ]);
  });

  test('shows preset passwords', async () => {
    const env = {
      IHUB_DEMO_ADMIN_PASSWORD: 'preset-admin',
      IHUB_DEMO_USER_PASSWORD: 'preset-user'
    };
    await run(env);
    expect(await shown(env)).toEqual([
      { username: 'admin', password: 'preset-admin' },
      { username: 'user', password: 'preset-user' }
    ]);
  });

  test('stops showing a password once it was changed', async () => {
    await run();
    const config = JSON.parse(await fs.readFile(usersFile, 'utf8'));
    const admin = config.users.user_demo_admin;
    admin.passwordHash = await bcrypt.hash(`${admin.id}:changed-by-admin`, 4);
    await fs.writeFile(usersFile, JSON.stringify(config));
    expect((await shown()).map(entry => entry.username)).toEqual(['user']);
  });

  test('shows nothing for an inactive account or a missing file', async () => {
    await run();
    const config = JSON.parse(await fs.readFile(usersFile, 'utf8'));
    config.users.user_demo_user.active = false;
    await fs.writeFile(usersFile, JSON.stringify(config));
    expect((await shown()).map(entry => entry.username)).toEqual(['admin']);

    await fs.rm(path.join(contentsPath, DEMO_CREDENTIALS_FILE));
    expect(await shown()).toEqual([]);
  });

  test('keeps the other account in the file when only one gets a new password', async () => {
    await run();
    const before = await readCredentialsFile();
    const config = JSON.parse(await fs.readFile(usersFile, 'utf8'));
    delete config.users.user_demo_user.passwordHash;
    await fs.writeFile(usersFile, JSON.stringify(config));
    await run();
    const after = await readCredentialsFile();
    expect(after.admin).toBe(before.admin);
    expect(after.user).not.toBe(before.user);
    expect((await shown()).map(entry => entry.password)).toEqual([after.admin, after.user]);
  });

  test('shows a renamed account under its new name', async () => {
    await run();
    const file = await readCredentialsFile();
    const config = JSON.parse(await fs.readFile(usersFile, 'utf8'));
    config.users.user_demo_admin.username = 'root';
    await fs.writeFile(usersFile, JSON.stringify(config));
    expect(await shown()).toContainEqual({ username: 'root', password: file.admin });
  });

  test('runs one comparison for requests that arrive together', async () => {
    await run();
    const users = await readUsers();
    let comparisons = 0;
    const compare = async (plain, hash) => {
      comparisons += 1;
      return bcrypt.compare(plain, hash);
    };
    const ask = () =>
      getDemoCredentialsForLogin({}, { contentsPath, env: {}, usersConfig: { users }, compare });
    const answers = await Promise.all([ask(), ask(), ask(), ask()]);
    expect(answers.every(answer => answer.length === 2)).toBe(true);
    expect(comparisons).toBe(2);
  });

  test('shows nothing before a password was set', async () => {
    expect(await shown()).toEqual([]);
  });
});
