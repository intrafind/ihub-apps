// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Entra (Microsoft Graph) service logs which endpoint failed without the
 * person it was about: a Graph path carries the user's UPN (`/users/<upn>`)
 * and a people search carries the searched name in its `$filter`. The logged
 * endpoint keeps the shape of the call, with the user segment replaced by a
 * placeholder and the query string dropped, and the search term is not logged.
 *
 * Graph is faked through `httpFetch`.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';

const httpFetch = jest.fn();
jest.unstable_mockModule('../../utils/httpConfig.js', () => ({ httpFetch }));

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.unstable_mockModule('../../utils/logger.js', () => ({ default: logger }));

jest.unstable_mockModule('../../configCache.js', () => ({
  default: { getIntegrations: () => ({ data: { installed: [] } }) }
}));
jest.unstable_mockModule('../../services/CredentialService.js', () => ({
  default: { tryResolveSecret: () => undefined }
}));

const { default: entraService, graphEndpointForLog } =
  await import('../../services/integrations/EntraService.js');

const UPN = 'ada.lovelace@corp.example';
const NAME = 'Ada Lovelace';

/** Everything the service logged, as one string. */
const allLogged = () =>
  JSON.stringify(
    [logger.info, logger.warn, logger.error, logger.debug].flatMap(fn => fn.mock.calls)
  );

beforeEach(() => {
  httpFetch.mockReset();
  for (const fn of Object.values(logger)) fn.mockClear();
  jest.spyOn(entraService, '_getAccessToken').mockResolvedValue('token');
});

describe('graphEndpointForLog()', () => {
  it.each([
    [`/users/${UPN}`, '/users/{user}'],
    [`/users/${UPN}/manager`, '/users/{user}/manager'],
    [`/users/${UPN}/photo/$value`, '/users/{user}/photo/$value'],
    [`/users/${UPN}/memberOf?$select=id,displayName`, '/users/{user}/memberOf'],
    [`/users?$filter=startswith(displayName,'Ada')`, '/users'],
    ['/groups/g-1/members?$select=id', '/groups/g-1/members'],
    ['/teams/t-1/channels', '/teams/t-1/channels']
  ])(
    'Given the Graph endpoint %s, When it is prepared for a log line, Then it reads %s',
    (endpoint, logged) => {
      expect(graphEndpointForLog(endpoint)).toBe(logged);
    }
  );
});

describe('EntraService log lines', () => {
  it('Given Graph has no such user, When the user details are fetched, Then the logged endpoint names no UPN', async () => {
    httpFetch.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });

    await entraService.getAllUserDetails(UPN);

    expect(logger.info).toHaveBeenCalledWith('Resource not found at endpoint', {
      component: 'EntraService',
      endpoint: '/users/{user}'
    });
    expect(allLogged()).not.toContain('ada');
  });

  it('Given Graph fails a people search, When the search is logged, Then neither the name nor the filter is on any line', async () => {
    httpFetch.mockResolvedValue({ ok: false, status: 400, json: async () => ({ code: 'bad' }) });

    await entraService.findUser(NAME);

    const [, meta] = logger.error.mock.calls.find(
      ([message]) => message === 'Error calling Graph API endpoint'
    );
    expect(meta.endpoint).toBe('/users');
    expect(allLogged()).not.toMatch(/Ada|Lovelace|startswith/);
  });

  it('Given the Graph request throws, When it is logged, Then the endpoint names no UPN', async () => {
    httpFetch.mockRejectedValue(new Error('socket hang up'));

    await entraService.getUserManager(UPN);

    const [, meta] = logger.error.mock.calls.find(
      ([message]) => message === 'Error calling Graph API endpoint'
    );
    expect(meta.endpoint).toBe('/users/{user}/manager');
    expect(allLogged()).not.toContain('ada');
  });
});
