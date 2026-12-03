// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Aborts of the iFinder browser calls through the REAL axios client of
 * `client/src/api/client.js`, with its response interceptor that retries a GET
 * once, one second after it got no response (S6a handover, "Things noticed").
 * E1 and E2 are GETs, so an abort can land while that retry waits; the hook
 * must still see an abort (`isAbort`, `browserErrorOf` null), and the retry
 * must never reach the server.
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

import { AxiosError, CanceledError } from 'axios';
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

  test('Given a GET that hangs, when its signal aborts, then it rejects as an abort and no second request is sent', async () => {
    const calls = networkDown({ hang: true });
    const controller = new AbortController();

    const pending = fetchIFinderProfiles({ signal: controller.signal }).catch(caught => caught);
    await flush();
    controller.abort();
    // The interceptor treats the cancellation as "no response" and waits before its retry,
    // which axios then refuses for the aborted signal (S6a handover: one second late).
    await jest.advanceTimersByTimeAsync(1000);
    const error = await pending;

    expect(calls).toHaveLength(1);
    expect(isAbort(error)).toBe(true);
    expect(browserErrorOf(error)).toBeNull();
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
