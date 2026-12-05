// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

jest.mock('../../../client/src/api/client', () => ({
  __esModule: true,
  API_REQUEST_TIMEOUT: 30000
}));

import { handleApiResponse } from '../../../client/src/api/utils/requestHandler';

/** A rejected axios call whose URL and problem body both carry what the user typed. */
const failingCall = (code = 'UPSTREAM_ERROR') =>
  Promise.reject(
    Object.assign(new Error('Request failed with status code 502'), {
      config: { url: '/api/ifinder/documents?q=secret-term&profileId=p1', method: 'get' },
      response: {
        status: 502,
        data: { title: 'Bad Gateway', detail: 'proxy echoed q=secret-term', code }
      }
    })
  );

describe('the console line of a failed API request', () => {
  let consoleError;

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('Given a failed request, when it is logged, then neither the response body nor the query string reaches the console', async () => {
    // Given a request that fails with a body and a URL holding the user's search term
    // When the shared handler logs the failure
    await expect(handleApiResponse(failingCall, null, null, false)).rejects.toBeTruthy();
    // Then the console line has the status and the path, and nothing the user typed
    expect(consoleError).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(consoleError.mock.calls[0]);
    expect(logged).not.toContain('secret-term');
    expect(logged).toContain('502');
    expect(logged).toContain('/api/ifinder/documents');
  });

  it('Given a known error code, when the failure is logged, then the code is kept', async () => {
    // Given a failure whose code is one of iHub's registry codes
    await expect(handleApiResponse(failingCall, null, null, false)).rejects.toBeTruthy();
    // Then the console line names it, so an operator can tell failures apart
    expect(consoleError.mock.calls[0][1].code).toBe('UPSTREAM_ERROR');
  });

  it('Given a code that is not a registry code, when the failure is logged, then the code is left out', async () => {
    // Given a proxy that answers with the user's search term as its code
    await expect(
      handleApiResponse(() => failingCall('secret-term'), null, null, false)
    ).rejects.toBeTruthy();
    // Then the console line does not carry it
    expect(JSON.stringify(consoleError.mock.calls[0])).not.toContain('secret-term');
  });
});
