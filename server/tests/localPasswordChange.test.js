// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A local user changes their own password (`POST /api/auth/user/_change-password`)
 * while `localAuth.allowPasswordChange` is on. The current password is checked
 * like a sign-in and counts towards the lockout; the new one ends every other
 * session of the user (utils/localSessionGeneration.js) and the caller gets a
 * new session cookie.
 */
import bcrypt from 'bcryptjs';
import fs from 'fs/promises';
import { jest } from '@jest/globals';
import os from 'os';
import path from 'path';

const platform = {
  jwt: { algorithm: 'HS256' },
  auth: { mode: 'local', jwtSecret: 'test-secret-key' },
  anonymousAuth: { enabled: false },
  localAuth: { enabled: true }
};
jest.unstable_mockModule('../configCache.js', () => ({
  __esModule: true,
  default: {
    getPlatform: () => platform,
    get: () => ({ data: null, etag: null }),
    setCacheEntry: () => {},
    getUI: () => ({ data: {} }),
    getGroups: () => ({ data: { groups: {} } })
  }
}));
jest.unstable_mockModule('../utils/adminRescue.js', () => ({
  __esModule: true,
  ensureFirstUserIsAdmin: async user => user
}));

const { default: express } = await import('express');
const { default: cookieParser } = await import('cookie-parser');
const { default: request } = await import('supertest');
const { default: registerAuthRoutes } = await import('../routes/auth.js');
const { default: jwtAuthMiddleware } = await import('../middleware/jwtAuth.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { resetLoginLockouts } = await import('../utils/loginLockout.js');
const { isCurrentSessionGeneration, recordSessionGeneration } =
  await import('../utils/localSessionGeneration.js');
const { tokenUserState } = await import('../utils/tokenUser.js');
const { decodeJwt } = await import('../utils/tokenService.js');

const USER_ID = 'user_1';
const OLD_PASSWORD = 'old-password';
const NEW_PASSWORD = 'new-password';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(jwtAuthMiddleware);
  registerAuthRoutes(app);
  app.get('/api/test/me', (req, res) => res.json({ id: req.user?.id ?? null }));
  app.use(errorHandler);
  return app;
}

/** The `authToken=…` pair of a response's Set-Cookie, for sending back. */
function sessionCookie(res) {
  const cookie = (res.headers['set-cookie'] || []).find(c => c.startsWith('authToken='));
  return cookie ? cookie.split(';')[0] : null;
}

async function readUser() {
  const data = JSON.parse(await fs.readFile(platform.localAuth.usersFile, 'utf8'));
  return data.users[USER_ID];
}

describe('session generation', () => {
  test('a record or token without a generation counts as 0', () => {
    expect(recordSessionGeneration(undefined)).toBe(0);
    expect(recordSessionGeneration({ sessionGeneration: 'x' })).toBe(0);
    expect(isCurrentSessionGeneration({}, {})).toBe(true);
    expect(isCurrentSessionGeneration({}, { sessionGeneration: 1 })).toBe(false);
    expect(isCurrentSessionGeneration({ sessionGeneration: 1 }, { sessionGeneration: 1 })).toBe(
      true
    );
  });
});

describe('POST /api/auth/user/_change-password', () => {
  let testDir;
  let app;

  const login = password =>
    request(app).post('/api/auth/local/login').send({ username: 'testuser', password });
  const change = (cookie, body) =>
    request(app).post('/api/auth/user/_change-password').set('Cookie', cookie).send(body);

  beforeEach(async () => {
    resetLoginLockouts();
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'password-change-test-'));
    const usersFile = path.join(testDir, 'users.json');
    // A cheap hash keeps the test fast; the format is the one hashPasswordWithUserId writes.
    const passwordHash = await bcrypt.hash(`${USER_ID}:${OLD_PASSWORD}`, 4);
    await fs.writeFile(
      usersFile,
      JSON.stringify({
        users: {
          [USER_ID]: {
            id: USER_ID,
            username: 'testuser',
            email: 'test@example.com',
            name: 'Test User',
            active: true,
            passwordHash,
            internalGroups: ['users']
          }
        }
      }),
      'utf8'
    );
    platform.localAuth = {
      enabled: true,
      allowPasswordChange: true,
      usersFile,
      lockout: { maxAttempts: 3, durationMinutes: 10 }
    };
    app = buildApp();
  });

  afterEach(async () => {
    platform.localAuth = { enabled: true };
    await fs.rm(testDir, { recursive: true, force: true });
  });

  test('changes the password, keeps this session and ends the others', async () => {
    const here = sessionCookie(await login(OLD_PASSWORD));
    const elsewhere = sessionCookie(await login(OLD_PASSWORD));
    expect(here).toBeTruthy();

    const res = await change(here, { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(204);
    const renewed = sessionCookie(res);
    expect(renewed).toBeTruthy();

    const stored = await readUser();
    expect(stored.sessionGeneration).toBe(1);
    expect(await bcrypt.compare(`${USER_ID}:${NEW_PASSWORD}`, stored.passwordHash)).toBe(true);

    // The new session works; the sessions from before the change do not.
    expect((await request(app).get('/api/test/me').set('Cookie', renewed)).body.id).toBe(USER_ID);
    expect((await request(app).get('/api/test/me').set('Cookie', elsewhere)).status).toBe(401);
    expect((await request(app).get('/api/test/me').set('Cookie', here)).status).toBe(401);

    // Signing in takes the new password, not the old one.
    expect((await login(OLD_PASSWORD)).status).toBe(401);
    const fresh = await login(NEW_PASSWORD);
    expect(fresh.status).toBe(200);
    expect(
      (await request(app).get('/api/test/me').set('Cookie', sessionCookie(fresh))).body.id
    ).toBe(USER_ID);
  });

  test('the session readers outside jwtAuth see an ended session as ended', async () => {
    const before = sessionCookie(await login(OLD_PASSWORD));
    const res = await change(before, { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(204);

    // The dictation socket and the OAuth consent pages ask tokenUserState().
    const claimsOf = cookie => decodeJwt(cookie.split('=')[1]).payload;
    expect(await tokenUserState(platform, claimsOf(before))).toBe('ended');
    expect(await tokenUserState(platform, claimsOf(sessionCookie(res)))).toBe('active');
  });

  test('refuses a wrong current password with 400, not 401, and counts it towards the lockout', async () => {
    const cookie = sessionCookie(await login(OLD_PASSWORD));
    const wrong = () => change(cookie, { currentPassword: 'nope', newPassword: NEW_PASSWORD });

    const first = await wrong();
    expect(first.status).toBe(400);
    expect(first.body.code).toBe('CURRENT_PASSWORD_INVALID');
    expect((await wrong()).status).toBe(400);
    expect((await wrong()).status).toBe(400);

    const locked = await change(cookie, {
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD
    });
    expect(locked.status).toBe(429);
    expect((await readUser()).sessionGeneration).toBeUndefined();
  });

  test.each([
    [{ currentPassword: OLD_PASSWORD, newPassword: '12345' }, 'PASSWORD_TOO_SHORT'],
    [{ currentPassword: OLD_PASSWORD, newPassword: OLD_PASSWORD }, 'PASSWORD_UNCHANGED'],
    [{ currentPassword: OLD_PASSWORD, newPassword: 'x'.repeat(1025) }, 'PASSWORD_TOO_LONG'],
    [{ currentPassword: OLD_PASSWORD }, 'BAD_REQUEST'],
    [{ newPassword: NEW_PASSWORD }, 'BAD_REQUEST']
  ])('refuses %j with %s', async (body, code) => {
    const cookie = sessionCookie(await login(OLD_PASSWORD));
    const res = await change(cookie, body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
  });

  test('stores the password as the sign-in compares it: without spaces at the ends', async () => {
    const cookie = sessionCookie(await login(OLD_PASSWORD));
    const res = await change(cookie, {
      currentPassword: ` ${OLD_PASSWORD} `,
      newPassword: `  ${NEW_PASSWORD}  `
    });
    expect(res.status).toBe(204);
    expect((await login(NEW_PASSWORD)).status).toBe(200);
    expect((await login(`  ${NEW_PASSWORD}  `)).status).toBe(200);
  });

  test('measures the length as the sign-in does: before control characters are removed', async () => {
    // Without them it is 8 characters long, but the sign-in refuses it as typed.
    const cookie = sessionCookie(await login(OLD_PASSWORD));
    const res = await change(cookie, {
      currentPassword: OLD_PASSWORD,
      newPassword: `abcdefgh${'\u0001'.repeat(1017)}`
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PASSWORD_TOO_LONG');
    expect((await readUser()).sessionGeneration).toBeUndefined();
  });

  test('refuses a new password of spaces only', async () => {
    const cookie = sessionCookie(await login(OLD_PASSWORD));
    const res = await change(cookie, { currentPassword: OLD_PASSWORD, newPassword: ' '.repeat(8) });
    expect(res.status).toBe(400);
    expect((await readUser()).sessionGeneration).toBeUndefined();
  });

  test('refuses a new password that bcrypt cannot tell from the current one', async () => {
    // bcrypt reads 72 bytes of "<id>:<password>": these two differ only after them.
    const longPassword = 'a'.repeat(80);
    const data = JSON.parse(await fs.readFile(platform.localAuth.usersFile, 'utf8'));
    data.users[USER_ID].passwordHash = await bcrypt.hash(`${USER_ID}:${longPassword}`, 4);
    await fs.writeFile(platform.localAuth.usersFile, JSON.stringify(data), 'utf8');

    const cookie = sessionCookie(await login(longPassword));
    const res = await change(cookie, {
      currentPassword: longPassword,
      newPassword: `${longPassword}b`
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PASSWORD_UNCHANGED');
  });

  test('refuses a request from another site before it checks the password', async () => {
    const cookie = sessionCookie(await login(OLD_PASSWORD));
    const res = await change(cookie, { currentPassword: 'nope', newPassword: NEW_PASSWORD })
      .set('Origin', 'https://other.example.com')
      .set('Sec-Fetch-Site', 'same-site');
    expect(res.status).toBe(403);
    // Not counted as a wrong password: the account is not on its way to a lockout.
    for (let i = 0; i < 3; i++) {
      await change(cookie, { currentPassword: 'nope', newPassword: NEW_PASSWORD })
        .set('Origin', 'https://other.example.com')
        .set('Sec-Fetch-Site', 'same-site');
    }
    expect((await login(OLD_PASSWORD)).status).toBe(200);
  });

  test('renews the framed-session cookie of a framed iHub as well', async () => {
    const token = sessionCookie(await login(OLD_PASSWORD)).split('=')[1];
    const res = await change(`authToken=${token}; authTokenEmbed=${token}`, {
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD
    }).set('Sec-Fetch-Site', 'same-origin');
    expect(res.status).toBe(204);
    const embed = (res.headers['set-cookie'] || []).find(c => c.startsWith('authTokenEmbed='));
    expect(embed).toBeTruthy();
    expect(embed).toContain(sessionCookie(res).split('=')[1]);

    const next = await request(app)
      .get('/api/test/me')
      .set('Cookie', `${sessionCookie(res)}; ${embed.split(';')[0]}`)
      .set('Sec-Fetch-Site', 'same-origin');
    expect(next.body.id).toBe(USER_ID);
  });

  test('refuses with 403 while the setting is off', async () => {
    const cookie = sessionCookie(await login(OLD_PASSWORD));
    platform.localAuth.allowPasswordChange = false;
    const res = await change(cookie, { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PASSWORD_CHANGE_DISABLED');
  });

  test('refuses an anonymous request with 401', async () => {
    const res = await request(app)
      .post('/api/auth/user/_change-password')
      .send({ currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(401);
  });

  test('the auth status says whether the signed-in user may change their password', async () => {
    const cookie = sessionCookie(await login(OLD_PASSWORD));
    let status = await request(app).get('/api/auth/status').set('Cookie', cookie);
    expect(status.body.authMethods.local.allowPasswordChange).toBe(true);
    expect(status.body.user.canChangePassword).toBe(true);

    platform.localAuth.allowPasswordChange = false;
    status = await request(app).get('/api/auth/status').set('Cookie', cookie);
    expect(status.body.authMethods.local.allowPasswordChange).toBe(false);
    expect(status.body.user.canChangePassword).toBe(false);
  });
});
