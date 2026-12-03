// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Aborts of the iFinder browser calls through the REAL axios client of
 * `client/src/api/client.js`, with its response interceptor that retries a GET
 * once, one second after it got no response. A cancelled GET is not retried
 * (it rejects at once); an abort that lands while the retry of a network
 * error waits must still read as an abort (`isAbort`, `browserErrorOf` null),
 * and the retry must never reach the server. Last, no console line of a
 * search, failed or aborted, carries the query.
 *
 * `client.js` reads `import.meta.env`, which jest's CommonJS transform cannot
 * run, so every other client test replaces the module. Here the module
 * factory loads a copy of the real file with `import.meta.env` replaced by a
 * plain object; the interceptors are the shipped ones.
 */

jest.mock('../../../client/src/api/client.js', () => {
  // Copy the real file to a temporary directory with `import.meta.env` replaced and its
  // relative imports made absolute; jest then transforms the copy as it does any module,
  // and the mocks of this file (runtimeBasePath) still apply to its imports.
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const file = require.resolve('../../../client/src/api/client.js');
  const source = fs
    .readFileSync(file, 'utf8')
    .replace(/import\.meta\.env/g, '({ VITE_API_URL: "/api", DEV: false })')
    .replace(
      /from '(\.{1,2}\/[^']+)'/g,
      (_, specifier) => `from '${path.resolve(path.dirname(file), specifier)}'`
    );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-client-'));
  const copy = path.join(dir, 'client.js');
  fs.writeFileSync(copy, source);
  try {
    return require(copy);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: p => `/api/${p}`,
  buildPath: p => p,
  buildAssetUrl: p => p
}));

import { inspect } from 'util';
import { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import { apiClient } from '../../../client/src/api/client.js';
import {
  fetchIFinderProfileConfig,
  fetchIFinderProfiles,
  searchIFinderDocuments
} from '../../../client/src/api/endpoints/ifinderBrowser.js';
import {
  browserErrorOf,
  errorCodeOf,
  isAbort
} from '../../../client/src/features/ifinder-browser/contract.js';

/** Let pending promise callbacks run without moving the fake clock. */
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

/**
 * An adapter that fails every request with "no response" (a network error),
 * or, when its signal is aborted while it waits, with a cancellation.
 */
function networkDown({ hang = false } = {}) {
  const calls = [];
  apiClient.defaults.adapter = config => {
    calls.push({ url: config.url, method: config.method, retry: config._retry === true });
    if (hang) {
      return new Promise((resolve, reject) => {
        config.signal?.addEventListener('abort', () => reject(new CanceledError(null, config)), {
          once: true
        });
      });
    }
    return Promise.reject(new AxiosError('Network Error', AxiosError.ERR_NETWORK, config));
  };
  return calls;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the real client.js: compiled and wired', () => {
  test('Given the compiled module, then it is the shipped client with its interceptors', () => {
    expect(apiClient.defaults.timeout).toBe(30000);
    expect(apiClient.defaults.withCredentials).toBe(true);
    expect(apiClient.interceptors.response.handlers.filter(Boolean)).toHaveLength(1);
  });
});

describe('abort while the GET retry interceptor waits', () => {
  test.each([
    ['E1 fetchIFinderProfiles', signal => fetchIFinderProfiles({ signal })],
    [
      'E2 fetchIFinderProfileConfig',
      signal => fetchIFinderProfileConfig({ profileId: 'contracts', signal })
    ]
  ])(
    'Given %s got no response and waits to retry, when the signal aborts, then it rejects as an abort and the retry never reaches the server',
    async (_, call) => {
      const calls = networkDown();
      const controller = new AbortController();

      const pending = call(controller.signal).catch(caught => caught);
      await flush();
      expect(calls).toHaveLength(1); // the first attempt failed; the interceptor now waits 1 s
      controller.abort();
      await jest.advanceTimersByTimeAsync(1000);
      const error = await pending;

      expect(calls).toHaveLength(1);
      expect(isAbort(error)).toBe(true);
      expect(browserErrorOf(error)).toBeNull();
      expect(errorCodeOf(error)).toBeNull();
    }
  );

  test('Given a GET waiting to retry, when its signal aborts, then it rejects as an abort at once, before the second is up, and leaves no timer behind', async () => {
    const calls = networkDown();
    const controller = new AbortController();
    let settled = false;

    const pending = fetchIFinderProfiles({ signal: controller.signal })
      .catch(caught => caught)
      .finally(() => {
        settled = true;
      });
    await flush();
    expect(calls).toHaveLength(1);
    expect(jest.getTimerCount()).toBe(1); // the retry wait
    controller.abort();
    await jest.advanceTimersByTimeAsync(0); // runs pending callbacks; the clock does not move

    expect(settled).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    const error = await pending;
    expect(isAbort(error)).toBe(true);
    expect(browserErrorOf(error)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  test('Given a GET whose signal aborted between the failure and the interceptor, then it is not retried and rejects as an abort without waiting', async () => {
    const controller = new AbortController();
    const calls = [];
    apiClient.defaults.adapter = config => {
      calls.push(config.url);
      // The caller gave up while the failed answer was on its way. axios itself already turns
      // this failure into a cancellation (dispatchRequest checks the signal); the interceptor's
      // own check of an aborted signal keeps it so if that ever changes.
      controller.abort();
      return Promise.reject(new AxiosError('Network Error', AxiosError.ERR_NETWORK, config));
    };
    let settled = false;

    const pending = fetchIFinderProfiles({ signal: controller.signal })
      .catch(caught => caught)
      .finally(() => {
        settled = true;
      });
    await jest.advanceTimersByTimeAsync(0);

    expect(settled).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    expect(isAbort(await pending)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(console.log).not.toHaveBeenCalledWith(
      'Network error, retrying request once:',
      expect.anything()
    );
  });

  test('Given a GET with a signal that stays active, when the network fails once, then it is retried once after the second and the abort listener of the wait is removed', async () => {
    const controller = new AbortController();
    const added = jest.spyOn(controller.signal, 'addEventListener');
    const removed = jest.spyOn(controller.signal, 'removeEventListener');
    const calls = [];
    apiClient.defaults.adapter = config => {
      calls.push(config._retry === true);
      if (calls.length === 1) {
        return Promise.reject(new AxiosError('Network Error', AxiosError.ERR_NETWORK, config));
      }
      return Promise.resolve({
        status: 200,
        statusText: 'OK',
        headers: {},
        data: { items: [], defaultProfile: null, fixed: false, hint: null },
        config
      });
    };

    const pending = fetchIFinderProfiles({ signal: controller.signal });
    await flush();
    await jest.advanceTimersByTimeAsync(999);
    expect(calls).toEqual([false]);
    await jest.advanceTimersByTimeAsync(1);
    const listing = await pending;

    expect(calls).toEqual([false, true]);
    expect(listing.items).toEqual([]);
    const abortListeners = spy =>
      spy.mock.calls.filter(([type]) => type === 'abort').map(([, listener]) => listener);
    expect(abortListeners(added)).toHaveLength(1);
    expect(abortListeners(removed)).toEqual(abortListeners(added));
  });

  test('Given a GET that hangs, when its signal aborts, then it rejects as an abort at once: the interceptor does not retry a cancellation', async () => {
    const calls = networkDown({ hang: true });
    const controller = new AbortController();
    let settled = false;

    const pending = fetchIFinderProfiles({ signal: controller.signal })
      .catch(caught => caught)
      .finally(() => {
        settled = true;
      });
    await flush();
    controller.abort();
    await jest.advanceTimersByTimeAsync(0); // runs pending callbacks; the clock does not move

    expect(settled).toBe(true);
    const error = await pending;
    expect(calls).toHaveLength(1);
    expect(isAbort(error)).toBe(true);
    expect(browserErrorOf(error)).toBeNull();
    expect(console.log).not.toHaveBeenCalledWith(
      'Network error, retrying request once:',
      expect.anything()
    );
  });

  test('Given a GET without an abort, when the network stays down, then it is retried once and then reads as "no answer" (code and status null)', async () => {
    const calls = networkDown();

    const pending = fetchIFinderProfiles().catch(caught => caught);
    await flush();
    await jest.advanceTimersByTimeAsync(1000);
    const error = await pending;

    expect(calls).toHaveLength(2);
    expect(calls[1].retry).toBe(true);
    expect(isAbort(error)).toBe(false);
    expect(browserErrorOf(error)).toMatchObject({ code: null, status: null, timeout: false });
  });
});

describe('POST calls are never retried', () => {
  test('Given E3 got no response, then it rejects at once without a retry', async () => {
    const calls = networkDown();

    const error = await searchIFinderDocuments({ q: 'x' }).catch(caught => caught);

    expect(calls).toHaveLength(1);
    expect(isAbort(error)).toBe(false);
    expect(browserErrorOf(error)).toMatchObject({ code: null, status: null });
  });

  test('Given E3 hangs, when its signal aborts, then it rejects as an abort at once (no wait, no retry)', async () => {
    const calls = networkDown({ hang: true });
    const controller = new AbortController();
    let settled = false;

    const pending = searchIFinderDocuments({ q: 'x', signal: controller.signal })
      .catch(caught => caught)
      .finally(() => {
        settled = true;
      });
    await flush();
    controller.abort();
    await jest.advanceTimersByTimeAsync(0); // runs pending callbacks; the clock does not move

    expect(settled).toBe(true);
    const error = await pending;
    expect(calls).toHaveLength(1);
    expect(isAbort(error)).toBe(true);
    expect(browserErrorOf(error)).toBeNull();
  });
});

describe('the query never reaches the console', () => {
  /** A problem answer of the server, as axios rejects it. */
  const problemAnswer = (config, status, code) =>
    Promise.reject(
      new AxiosError(
        `Request failed with status code ${status}`,
        status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
        config,
        {},
        {
          status,
          statusText: code,
          data: {
            type: `urn:ihub:problem:${code}`,
            title: code,
            status,
            detail: 'The request failed.',
            code,
            ...(status === 400
              ? { errors: [{ pointer: '/q', code: 'QUERY_SYNTAX', message: 'Check the query.' }] }
              : {})
          },
          headers: new AxiosHeaders({ 'content-type': 'application/problem+json' }),
          config
        }
      )
    );

  test('Given a search with a sentinel q, when one call is aborted, one fails with 400 and one with 500, then no console argument contains the sentinel', async () => {
    jest.useRealTimers();
    const sentinel = `SENTINEL-q-${Math.random().toString(36).slice(2)}`;
    const methods = ['log', 'info', 'warn', 'error', 'debug'];
    const spies = methods.map(method => jest.spyOn(console, method).mockImplementation(() => {}));
    const answers = ['hang', 400, 500, 200];
    apiClient.defaults.adapter = config => {
      const answer = answers.shift();
      if (answer === 'hang') {
        return new Promise((resolve, reject) => {
          config.signal?.addEventListener('abort', () => reject(new CanceledError(null, config)), {
            once: true
          });
        });
      }
      if (answer === 400) return problemAnswer(config, 400, 'VALIDATION_FAILED');
      if (answer === 500) return problemAnswer(config, 500, 'INTERNAL_ERROR');
      return Promise.resolve({
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: {
          items: [],
          nextCursor: null,
          total: 0,
          truncated: false,
          facets: [],
          profileId: 'p'
        }
      });
    };
    const request = {
      profileId: 'contracts',
      q: sentinel,
      filters: [{ facet: 'application.keyword', values: [sentinel] }]
    };

    const controller = new AbortController();
    const aborted = searchIFinderDocuments({ ...request, signal: controller.signal }).catch(
      caught => caught
    );
    await flush();
    controller.abort();
    const results = [
      await aborted,
      await searchIFinderDocuments(request).catch(caught => caught),
      await searchIFinderDocuments(request).catch(caught => caught),
      await searchIFinderDocuments(request)
    ];

    expect(isAbort(results[0])).toBe(true);
    expect(errorCodeOf(results[1])).toBe('VALIDATION_FAILED');
    expect(errorCodeOf(results[2])).toBe('INTERNAL_ERROR');
    expect(results[3].total).toBe(0);
    // The failures were logged (the check would pass trivially otherwise) ...
    expect(console.error).toHaveBeenCalled();
    // ... and no argument of any console call holds the query or the filter value.
    for (const spy of spies) {
      for (const args of spy.mock.calls) {
        for (const arg of args) {
          expect(inspect(arg, { depth: 20, maxStringLength: Infinity })).not.toContain(sentinel);
        }
      }
    }
  });
});
