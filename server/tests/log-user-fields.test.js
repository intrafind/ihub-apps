// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `userLogFields()` (`telemetry/identity.js`) is how a call site names a user on a
 * log line itself. It follows `telemetry.spans.userIdMode` exactly as the user
 * the logger adds from the request context does:
 *
 * - `pseudonymised` (default): `user.hash`, the span's pseudonym;
 * - `off`: nothing;
 * - `clear`: `userId` in clear text.
 *
 * A role names a second person on the same line (`target.user.hash` /
 * `targetUserId`), so the request's own user is still added from the context.
 *
 * The last tests run two call sites that used to write the login in clear
 * text (the iFinder JWT subject in the message, the NTLM user name) and check
 * that it is gone in `pseudonymised` mode.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import winston from 'winston';
import {
  configureIdentity,
  pseudonymise,
  resetIdentityForTests,
  setPseudonymKeySource,
  userLogFields
} from '../telemetry/identity.js';
import logger, { addLogTransport, setLogLevel } from '../utils/logger.js';
import { runWithContext } from '../utils/requestContext.js';

const KEY = 'b'.repeat(64);
const USER = 'jdoe@example.com';
const ADMIN = 'admin';
const captured = [];

/** The lines logged while `fn` runs. */
function linesOf(fn) {
  const from = captured.length;
  fn();
  return captured.slice(from);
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
  setLogLevel('info');
});

describe('userLogFields() follows telemetry.spans.userIdMode', () => {
  test('Given mode pseudonymised, When a user is named, Then only user.hash is returned and it is the span pseudonym', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    expect(userLogFields(USER)).toEqual({ 'user.hash': pseudonymise(USER, 'user') });
  });

  test('Given mode off, When a user is named, Then nothing is returned', () => {
    configureIdentity({ spans: { userIdMode: 'off' } });

    expect(userLogFields(USER)).toEqual({});
  });

  test('Given mode clear, When a user is named, Then the clear userId is returned', () => {
    configureIdentity({ spans: { userIdMode: 'clear' } });

    expect(userLogFields(USER)).toEqual({ userId: USER });
  });

  test('Given telemetry never configured the identity, When a user is named, Then it is pseudonymised', () => {
    expect(userLogFields(USER)).toEqual({ 'user.hash': pseudonymise(USER, 'user') });
  });

  test('Given mode pseudonymised and no installation key yet, When a user is named, Then nothing is returned, never the clear id', () => {
    setPseudonymKeySource(() => null);
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    expect(userLogFields(USER)).toEqual({});
  });

  test('Given no id, When userLogFields is called, Then nothing is returned in any mode', () => {
    for (const userIdMode of ['pseudonymised', 'off', 'clear']) {
      configureIdentity({ spans: { userIdMode } });
      expect(userLogFields(undefined)).toEqual({});
      expect(userLogFields(null)).toEqual({});
      expect(userLogFields('')).toEqual({});
    }
  });
});

describe('userLogFields() with a role names a second person', () => {
  test('Given mode pseudonymised, When the target of an admin action is named, Then it is target.user.hash with the same pseudonym', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    expect(userLogFields(USER, 'target')).toEqual({
      'target.user.hash': pseudonymise(USER, 'user')
    });
  });

  test('Given mode clear, When the target of an admin action is named, Then it is targetUserId in clear text', () => {
    configureIdentity({ spans: { userIdMode: 'clear' } });

    expect(userLogFields(USER, 'target')).toEqual({ targetUserId: USER });
  });

  test('Given mode off, When the target of an admin action is named, Then nothing is returned', () => {
    configureIdentity({ spans: { userIdMode: 'off' } });

    expect(userLogFields(USER, 'target')).toEqual({});
  });

  test('Given an admin request, When the line names the account the admin changed, Then both people are on the line, neither in clear', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    const [line] = linesOf(() =>
      runWithContext({ userId: ADMIN }, () => {
        logger.info('Deleted user', { component: 'AdminAuth', ...userLogFields(USER, 'target') });
      })
    );

    expect(line['user.hash']).toBe(pseudonymise(ADMIN, 'user'));
    expect(line['target.user.hash']).toBe(pseudonymise(USER, 'user'));
    expect(JSON.stringify(line)).not.toContain(USER);
  });

  test('Given a request of another user, When a line names a user without a role, Then the caller field wins over the request user', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });

    const [line] = linesOf(() =>
      runWithContext({ userId: ADMIN }, () => {
        logger.info('Token refreshed', { component: 'OAuth', ...userLogFields(USER) });
      })
    );

    expect(line['user.hash']).toBe(pseudonymise(USER, 'user'));
  });
});

describe('call sites that named the user in clear text', () => {
  let generateIFinderJWT;
  let processNtlmUser;

  beforeAll(async () => {
    // config.js reads the signing key from the environment when it is first imported.
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    });
    process.env.IFINDER_PRIVATE_KEY = privateKey;
    ({ generateIFinderJWT } = await import('../utils/iFinderJwt.js'));
    ({ processNtlmUser } = await import('../middleware/ntlmAuth.js'));
  });

  afterAll(() => {
    delete process.env.IFINDER_PRIVATE_KEY;
  });

  test('Given mode pseudonymised, When an iFinder JWT is generated, Then the log lines carry the subject as a pseudonym, not the email', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });
    setLogLevel('debug');

    const lines = linesOf(() => {
      generateIFinderJWT({ id: 'jdoe', email: USER, name: 'Jane Doe' });
    });

    const generating = lines.find(line => line.message.startsWith('Generating iFinder JWT'));
    expect(generating['subject.user.hash']).toBe(pseudonymise(USER, 'user'));
    expect(generating.jwtSubjectField).toBe('email');
    for (const line of lines) {
      expect(JSON.stringify(line)).not.toContain(USER);
      expect(JSON.stringify(line)).not.toContain('Jane Doe');
    }
    setLogLevel('info');
  });

  test('Given mode clear, When an iFinder JWT is generated, Then support can read the subject as subjectUserId', () => {
    configureIdentity({ spans: { userIdMode: 'clear' } });

    const lines = linesOf(() => {
      generateIFinderJWT({ id: 'jdoe', email: USER });
    });

    const generating = lines.find(line => line.message.startsWith('Generating iFinder JWT'));
    expect(generating.subjectUserId).toBe(USER);
  });

  test('Given mode pseudonymised, When NTLM reports an unauthenticated user, Then no line names the user or the workstation in clear', () => {
    configureIdentity({ spans: { userIdMode: 'pseudonymised' } });
    setLogLevel('debug');

    const lines = linesOf(() => {
      const user = processNtlmUser(
        {
          ntlm: {
            DomainName: 'CORP',
            UserName: 'jdoe',
            Workstation: 'JDOE-LAPTOP',
            Authenticated: false
          }
        },
        {}
      );
      expect(user).toBeNull();
    });

    const rejected = lines.find(line => line.message === 'NTLM Auth: user not authenticated');
    expect(rejected['user.hash']).toBe(pseudonymise('jdoe', 'user'));
    const raw = lines.find(line => line.message === 'NTLM Auth: raw NTLM data');
    expect(raw.ntlm).toEqual({
      domain: 'CORP',
      authenticated: false,
      fields: ['DomainName', 'UserName', 'Workstation', 'Authenticated']
    });
    for (const line of lines) {
      expect(JSON.stringify(line)).not.toContain('jdoe');
      expect(JSON.stringify(line)).not.toContain('JDOE-LAPTOP');
    }
    setLogLevel('info');
  });
});
