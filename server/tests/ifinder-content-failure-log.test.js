// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The log line of a failed iFinder content fetch (`iFinderService.getContent`,
 * `Content fetch error`) says what failed by the HTTP status iFinder answered
 * with, also for the 403, 404 and 413 refusals, whose errors carry a message
 * for the caller and no status. It never holds the document id or the body
 * iFinder answered with (plan 4.8).
 */
import { jest } from '@jest/globals';

const DOC = 'zq-content-failure-doc-5c1a';
const BODY = 'zq-content-failure-body-9e27';

const records = [];
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: Object.fromEntries(
    ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly', 'log'].map(level => [
      level,
      (...args) => records.push({ level, args })
    ])
  )
}));

let status = 200;
jest.unstable_mockModule('../requestThrottler.js', () => ({
  throttledFetch: async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', 'text/plain']]),
    json: async () => ({ message: BODY }),
    text: async () => BODY,
    body: { cancel: async () => {} }
  })
}));

jest.unstable_mockModule('../services/integrations/iFinderTokenProvider.js', () => ({
  default: { getAuthorizationHeader: async () => 'Bearer test' }
}));

const { serializeLogRecords } = await import('./helpers/serializeLogRecords.js');
const { default: configCache } = await import('../configCache.js');
const { installationsFor } = await import('./helpers/installedIFinder.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');

const USER = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['users'] };

beforeAll(() => {
  configCache.setCacheEntry(
    'config/integrations.json',
    installationsFor({
      iFinder: { baseUrl: 'https://ifinder.test', defaultSearchProfile: 'standard' }
    })
  );
  iFinderService.resetConfig();
});

beforeEach(() => {
  records.length = 0;
});

/** The `Content fetch error` records. */
const failures = () => records.filter(entry => entry.args[0] === 'Content fetch error');

describe('Given a captured record that holds an Error, when the records are serialized for the privacy check, then its message and stack are inspected', () => {
  test('an Error named after the document is caught', () => {
    const leaking = [{ level: 'error', args: ['Content fetch error', { error: new Error(DOC) }] }];
    expect(serializeLogRecords(leaking)).toContain(DOC);
  });
});

describe('Given iFinder refuses a document content fetch, when the failure is logged, then the line names the status and neither the document id nor the body', () => {
  test.each([403, 404, 413, 500])('a %i is logged with its status', async answered => {
    status = answered;
    await expect(
      iFinderService.getContent({ documentId: DOC, user: USER, chatId: 'chat-1' })
    ).rejects.toThrow();
    expect(failures()).toHaveLength(1);
    expect(failures()[0].level).toBe('error');
    expect(failures()[0].args[1]).toMatchObject({
      component: 'IFinderService',
      operation: 'content',
      status: answered
    });
    const logged = serializeLogRecords(records);
    expect(logged).not.toContain(DOC);
    expect(logged).not.toContain(BODY);
  });
});
