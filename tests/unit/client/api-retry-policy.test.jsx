// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * When the axios client sends a failed request once more
 * (`client/src/api/utils/retryPolicy.js`, used by the response interceptor of
 * `client/src/api/client.js`): a GET without a response is retried once,
 * except a GET to an interactive iFinder route that timed out. The server
 * already waited for iFinder up to its own deadline; a second attempt only
 * doubles the wait (slice S1b of the iFinder project browser).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  isCancelledRequest,
  isRequestTimeout,
  shouldRetryOnce
} from '../../../client/src/api/utils/retryPolicy';

/** An axios error without a response. */
const failed = (url, { method = 'get', code = 'ERR_NETWORK', retried = false } = {}) => ({
  code,
  config: { method, url, ...(retried ? { _retry: true } : {}) }
});

describe('Given a GET that timed out', () => {
  test.each([
    '/integrations/ifinder/search-profiles',
    '/integrations/ifinder/search-profiles/standard/_search',
    '/integrations/ifinder/profiles',
    '/integrations/ifinder/profiles/standard',
    '/integrations/ifinder/profiles/standard/facets/author/values?prefix=m'
  ])('to the interactive iFinder route %s, then it is not retried', url => {
    expect(shouldRetryOnce(failed(url, { code: 'ECONNABORTED' }))).toBe(false);
    expect(shouldRetryOnce(failed(url, { code: 'ETIMEDOUT' }))).toBe(false);
  });

  test.each([
    '/apps',
    '/projects/p1/items',
    '/projects/pickers/pages',
    // A path that names iFinder outside `/integrations/ifinder/` is an ordinary route (this one is
    // the old document picker's, removed in S6c).
    '/projects/pickers/ifinder/search?q=lease',
    '/integrations/jira/issues'
  ])('to another route (%s), then it keeps its single retry', url => {
    expect(shouldRetryOnce(failed(url, { code: 'ECONNABORTED' }))).toBe(true);
  });
});

describe('Given a GET to an interactive iFinder route that failed without a timeout', () => {
  test('a network error is still retried once', () => {
    expect(shouldRetryOnce(failed('/integrations/ifinder/profiles/standard/_search'))).toBe(true);
  });
});

describe('the retry stays single and for GETs without a response only', () => {
  test('a request that was retried already is not retried again', () => {
    expect(shouldRetryOnce(failed('/apps', { retried: true }))).toBe(false);
  });

  test('a POST is not retried', () => {
    expect(shouldRetryOnce(failed('/apps', { method: 'post' }))).toBe(false);
  });

  test('a request that got a response is not retried', () => {
    expect(shouldRetryOnce({ ...failed('/apps'), response: { status: 502 } })).toBe(false);
  });

  test('an error without a request config is not retried', () => {
    expect(shouldRetryOnce({ code: 'ERR_NETWORK' })).toBe(false);
  });
});

test('isRequestTimeout reads the codes axios sets for its own timeout', () => {
  expect(isRequestTimeout({ code: 'ECONNABORTED' })).toBe(true);
  expect(isRequestTimeout({ code: 'ETIMEDOUT' })).toBe(true);
  expect(isRequestTimeout({ code: 'ERR_NETWORK' })).toBe(false);
  expect(isRequestTimeout(undefined)).toBe(false);
});

test('the response interceptor of the api client decides by this policy', () => {
  const client = fs.readFileSync(path.join(__dirname, '../../../client/src/api/client.js'), 'utf8');
  expect(client).toMatch(/import \{ shouldRetryOnce \} from '\.\/utils\/retryPolicy'/);
  expect(client).toMatch(/if \(shouldRetryOnce\(error\)\)/);
});

describe('Given a GET its caller cancelled (CR1: the picker closed, a newer search replaced it)', () => {
  test.each([
    '/integrations/ifinder/profiles/standard/_search',
    '/integrations/ifinder/profiles',
    '/apps'
  ])('to %s, then it is not retried', url => {
    const cancelled = { ...failed(url, { code: 'ERR_CANCELED' }), name: 'CanceledError' };
    expect(isCancelledRequest(cancelled)).toBe(true);
    expect(shouldRetryOnce(cancelled)).toBe(false);
  });

  test('an error that wraps a cancelled request (`originalError`) is cancelled too; a network error is not', () => {
    expect(isCancelledRequest({ originalError: { code: 'ERR_CANCELED' } })).toBe(true);
    expect(isCancelledRequest({ code: 'ERR_NETWORK' })).toBe(false);
    expect(isCancelledRequest(undefined)).toBe(false);
  });
});
