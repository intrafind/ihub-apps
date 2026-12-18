// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * GET /api/auth/status sends the demo accounts with their passwords only while
 * local sign-in is on and the login page lists them; a failure to read them
 * leaves the rest of the status intact.
 */
import { jest } from '@jest/globals';

let platform;
const getDemoCredentialsForLogin = jest.fn();

jest.unstable_mockModule('../configCache.js', () => ({
  __esModule: true,
  default: {
    getPlatform: () => platform,
    getUI: () => ({ data: {} }),
    get: () => ({ data: null, etag: null }),
    setCacheEntry: () => {}
  }
}));
jest.unstable_mockModule('../utils/demoAccountPasswords.js', () => ({
  __esModule: true,
  getDemoCredentialsForLogin
}));

const { default: express } = await import('express');
const { default: request } = await import('supertest');
const { default: registerAuthRoutes } = await import('../routes/auth.js');

const SHOWN = [{ username: 'admin', password: 'generated-admin' }];

async function status(localAuth) {
  platform = { auth: { mode: 'local' }, localAuth };
  const app = express();
  registerAuthRoutes(app);
  const res = await request(app).get('/api/auth/status');
  expect(res.status).toBe(200);
  return res.body.authMethods.local;
}

beforeEach(() => {
  getDemoCredentialsForLogin.mockReset();
  getDemoCredentialsForLogin.mockResolvedValue(SHOWN);
});

test('sends the demo accounts while the login page lists them', async () => {
  expect((await status({ enabled: true })).demoAccounts).toEqual(SHOWN);
  expect((await status({ enabled: true, showDemoAccounts: true })).demoAccounts).toEqual(SHOWN);
});

test('sends none when the list is off or local sign-in is off', async () => {
  expect((await status({ enabled: true, showDemoAccounts: false })).demoAccounts).toEqual([]);
  expect((await status({ enabled: false })).demoAccounts).toEqual([]);
  expect(getDemoCredentialsForLogin).not.toHaveBeenCalled();
});

test('answers without them when they cannot be read', async () => {
  getDemoCredentialsForLogin.mockRejectedValue(new Error('EACCES'));
  const local = await status({ enabled: true });
  expect(local.demoAccounts).toEqual([]);
  expect(local.enabled).toBe(true);
});
