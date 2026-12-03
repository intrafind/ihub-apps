// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether iFinder writes a search to its query log. iFinder's public search
 * API logs a search whose request leaves `query_logging` out, so a lookup that
 * must stay out of the log (project titles, the readability check before
 * documents are added) has to send `query_logging=disable` explicitly.
 */
import { jest } from '@jest/globals';

const throttledFetchMock = jest.fn();

jest.unstable_mockModule('../requestThrottler.js', () => ({
  throttledFetch: throttledFetchMock
}));

const USER = { id: 'u1', name: 'Tester' };

/** The `query_logging` values of the one search request that was sent. */
function queryLoggingSent() {
  expect(throttledFetchMock).toHaveBeenCalledTimes(1);
  const [, url] = throttledFetchMock.mock.calls[0];
  return new URL(url).searchParams.getAll('query_logging');
}

describe('iFinderService.search query logging', () => {
  let iFinderService;
  let iFinderTokenProvider;

  beforeEach(async () => {
    jest.resetAllMocks();
    ({ default: iFinderService } = await import('../services/integrations/iFinderService.js'));
    ({ default: iFinderTokenProvider } =
      await import('../services/integrations/iFinderTokenProvider.js'));
    iFinderService.getConfig = () => ({
      enabled: true,
      baseUrl: 'https://ifinder.example',
      defaultSearchProfile: 'p1',
      endpoints: { search: '/profiles/{profileId}/_search' }
    });
    iFinderTokenProvider.getAuthorizationHeader = async () => 'Bearer test';
    throttledFetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results: [], metadata: {} })
    });
  });

  test('a lookup with query logging off asks iFinder to disable it', async () => {
    // Given a search with query logging turned off
    // When it is sent to iFinder
    await iFinderService.search({
      query: '_id:"doc-1"',
      chatId: 'c1',
      user: USER,
      queryLogging: false
    });
    // Then the request says disable, since a missing parameter means enable to iFinder
    expect(queryLoggingSent()).toEqual(['disable']);
  });

  test('a search with the default asks iFinder to log it', async () => {
    // Given a search that does not set query logging
    // When it is sent to iFinder
    await iFinderService.search({ query: 'report', chatId: 'c1', user: USER });
    // Then the request says enable
    expect(queryLoggingSent()).toEqual(['enable']);
  });
});
