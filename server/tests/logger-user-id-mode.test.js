// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The user the request context adds to every log line follows
 * `telemetry.spans.userIdMode`, the setting that already decides how a span
 * names the user (`telemetry/identity.js`):
 *
 * - `pseudonymised` (default, also when the setting is absent): `user.hash`,
 *   the same pseudonym a span carries, so a log line and a span of one user
 *   can be correlated; never the clear id;
 * - `off`: no user field;
 * - `clear`: `userId` in clear text, as before.
 *
 * `anonymous` is treated like any other id, as telemetry treats it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import winston from 'winston';
import {
  configureIdentity,
  pseudonymise,
  resetIdentityForTests,
  setPseudonymKeySource,
  userSpanAttributes
} from '../telemetry/identity.js';
import { exportedLogAttributes } from '../telemetry/logBridge.js';
import logger, { addLogTransport } from '../utils/logger.js';
import { runWithContext } from '../utils/requestContext.js';

const KEY = 'a'.repeat(64);
const USER = 'DOMAIN\\jdoe';
const captured = [];

/** Log one line inside a request whose context names `userId`; returns the line. */
function logInRequest(userId, meta = {}) {
  let line;
  runWithContext({ userId, ip: '203.0.113.7' }, () => {
    logger.info('Something happened', { component: 'Test', ...meta });
    line = captured.at(-1);
  });
  return line;
}

beforeAll(() => {
  addLogTransport(
    new (class extends winston.Transport {
      log(info, callback) {
        captured.push(info);
        callback();
      }
    })()
  );
});

beforeEach(() => {
  resetIdentityForTests();
  setPseudonymKeySource(() => KEY);
});

afterAll(() => {
  resetIdentityForTests();
});

describe('request log lines follow telemetry.spans.userIdMode', () => {
  test('Given mode pseudonymised, When a request logs, Then the line carries user.hash and no clear id', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    const line = logInRequest(USER);

    expect(line['user.hash']).toMatch(/^[0-9a-f]{32}$/);
    expect(line).not.toHaveProperty('userId');
    expect(line).not.toHaveProperty('user.id');
    expect(JSON.stringify(line)).not.toContain('jdoe');
  });

  test('Given mode pseudonymised, When a request logs, Then the pseudonym equals what telemetry puts on a span for the same user', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    const line = logInRequest(USER);

    expect(line['user.hash']).toBe(userSpanAttributes(USER)['user.hash']);
    expect(line['user.hash']).toBe(pseudonymise(USER, 'user'));
  });

  test('Given mode off, When a request logs, Then the line has no user field at all', () => {
    configureIdentity({ spans: { userIdMode: 'off' } });

    const line = logInRequest(USER);

    expect(line).not.toHaveProperty('userId');
    expect(line).not.toHaveProperty('user.hash');
    expect(line).not.toHaveProperty('user.id');
  });

  test('Given mode clear, When a request logs, Then the line carries the clear userId as before', () => {
    configureIdentity({ spans: { userIdMode: 'clear' } });

    const line = logInRequest(USER);

    expect(line.userId).toBe(USER);
    expect(line).not.toHaveProperty('user.hash');
  });

  test('Given no userIdMode in the telemetry settings, When a request logs, Then the line is pseudonymised', () => {
    configureIdentity({ spans: {} });
    expect(logInRequest(USER)['user.hash']).toBe(pseudonymise(USER, 'user'));

    configureIdentity({});
    expect(logInRequest(USER)['user.hash']).toBe(pseudonymise(USER, 'user'));
    expect(logInRequest(USER)).not.toHaveProperty('userId');
  });

  test('Given telemetry never configured the identity, When a request logs, Then the line is pseudonymised', () => {
    // resetIdentityForTests() in beforeEach leaves the module default in place.
    const line = logInRequest(USER);

    expect(line['user.hash']).toBe(pseudonymise(USER, 'user'));
    expect(line).not.toHaveProperty('userId');
  });

  test('Given an unknown userIdMode, When a request logs, Then the line is pseudonymised', () => {
    configureIdentity({ spans: { userIdMode: 'verbatim' } });

    const line = logInRequest(USER);

    expect(line['user.hash']).toBe(pseudonymise(USER, 'user'));
    expect(line).not.toHaveProperty('userId');
  });

  test('Given an anonymous request, When it logs, Then the user is treated as telemetry treats it in every mode', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });
    const pseudonymised = logInRequest('anonymous');
    expect(pseudonymised['user.hash']).toBe(userSpanAttributes('anonymous')['user.hash']);
    expect(pseudonymised).not.toHaveProperty('userId');

    configureIdentity({ spans: { userIdMode: 'off' } });
    const off = logInRequest('anonymous');
    expect(off).not.toHaveProperty('userId');
    expect(off).not.toHaveProperty('user.hash');

    configureIdentity({ spans: { userIdMode: 'clear' } });
    expect(logInRequest('anonymous').userId).toBe('anonymous');
  });

  test('Given mode pseudonymised and no installation key loaded yet, When a request logs, Then the user is left out, never written in clear', () => {
    setPseudonymKeySource(() => null);
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    const line = logInRequest(USER);

    expect(line).not.toHaveProperty('userId');
    expect(line).not.toHaveProperty('user.hash');
    expect(JSON.stringify(line)).not.toContain('jdoe');
  });

  test('Given a request before authentication resolved, When it logs, Then no user field is written', () => {
    configureIdentity({ spans: { userIdMode: 'clear' } });

    const line = logInRequest(undefined);

    expect(line).not.toHaveProperty('userId');
    expect(line).not.toHaveProperty('user.hash');
  });

  test('Given a log line outside any request, When it is written, Then it carries no user field', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    logger.info('Startup', { component: 'Test' });
    const line = captured.at(-1);

    expect(line).not.toHaveProperty('userId');
    expect(line).not.toHaveProperty('user.hash');
  });

  test('Given an admin switches the mode at runtime, When the next request logs, Then the line follows the new mode', () => {
    configureIdentity({ spans: { userIdMode: 'clear' } });
    expect(logInRequest(USER).userId).toBe(USER);

    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });
    const line = logInRequest(USER);
    expect(line).not.toHaveProperty('userId');
    expect(line['user.hash']).toBe(pseudonymise(USER, 'user'));
  });

  test('Given a caller that sets a user field itself, When it logs in a request, Then the caller field is kept', () => {
    configureIdentity({ spans: { userIdMode: 'clear' } });
    expect(logInRequest(USER, { userId: 'audited-subject' }).userId).toBe('audited-subject');

    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });
    expect(logInRequest(USER, { 'user.hash': 'f'.repeat(32) })['user.hash']).toBe('f'.repeat(32));
  });

  test('Given mode pseudonymised, When the line is exported over OpenTelemetry, Then the record keeps the same user.hash', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    const line = logInRequest(USER);

    expect(exportedLogAttributes(line)).toEqual({
      component: 'Test',
      'user.hash': pseudonymise(USER, 'user')
    });
  });

  test('Given a user.hash that is not a pseudonym, When the line is exported, Then it is not sent', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    expect(exportedLogAttributes({ component: 'Test', 'user.hash': 'jdoe@example.com' })).toEqual({
      component: 'Test'
    });
  });

  test('Given mode off, When a line with a user.hash field is exported, Then no user is sent', () => {
    configureIdentity({ spans: { userIdMode: 'off' } });

    expect(exportedLogAttributes({ component: 'Test', 'user.hash': 'f'.repeat(32) })).toEqual({
      component: 'Test'
    });
  });
});
