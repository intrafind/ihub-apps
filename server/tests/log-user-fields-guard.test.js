// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Guard: no log call in the server writes a user identity itself.
 *
 * The logger names the request's user as `telemetry.spans.userIdMode` allows,
 * but a field the caller passes is written as it is ("caller fields win"). So
 * `logger.info('Login', { userId: user.id })` would put the login on the line
 * in clear text whatever the mode. A call site names a user through
 * `...userLogFields(id)` (or `userLogFields(id, 'target')` for a second
 * person); see docs/logging.md.
 *
 * The first block tests the scanner on planted examples, the last one runs it
 * over every server source file and names each offending file:line.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';
import { findRawIdentityLogFields } from './helpers/logIdentityScanner.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Directories under server/ that hold no server code to check. */
const SKIPPED_DIRS = new Set(['node_modules', 'tests', '__tests__', 'coverage']);

/** Every server source file, tests excluded. */
function serverSourceFiles(dir = SERVER_DIR, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) serverSourceFiles(full, out);
    else if (/\.(?:js|mjs)$/.test(entry.name) && !/\.test\.js$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** The identities the scanner finds in a snippet, as `line:kind:name`. */
function scan(source) {
  return findRawIdentityLogFields(source).map(hit => `${hit.line}:${hit.kind}:${hit.name}`);
}

describe('the log identity scanner', () => {
  test('Given a log call with a raw userId field, When scanned, Then the key and its value are reported on their line', () => {
    const source = [
      "logger.info('Token refreshed', {",
      "  component: 'OAuth',",
      '  userId: tokenData.userId',
      '});'
    ].join('\n');

    expect(scan(source)).toEqual(['3:key:userId', '3:value:tokenData.userId']);
  });

  test('Given shorthand and quoted identity keys, When scanned, Then each is reported', () => {
    const source = [
      "logger.warn('Login failed', { component: 'LdapAuth', username });",
      "this.logger.error('x', { 'email': address });",
      "log.debug('y', { targetUserId: id, createdBy });"
    ].join('\n');

    expect(scan(source)).toEqual([
      '1:key:username',
      '2:key:email',
      '3:key:targetUserId',
      '3:key:createdBy'
    ]);
  });

  test('Given an identity interpolated into the message text, When scanned, Then the expression is reported', () => {
    const source = [
      'logger.info(`Generating iFinder JWT for user ${payload.sub}`, { component: "iFinderJwt" });',
      "appLogger.info('Signed in ' + req.user.id);"
    ].join('\n');

    expect(scan(source)).toEqual(['1:value:payload.sub', '2:value:req.user.id']);
  });

  test('Given an identity under a neutral key, When scanned, Then the value is reported', () => {
    const source = "logger.info('Started', { component: 'Agents', actorName: req.user?.id });";

    expect(scan(source)).toEqual(['1:value:req.user?.id']);
  });

  test('Given identities passed through userLogFields, When scanned, Then nothing is reported', () => {
    const source = [
      "logger.info('Deleted user', {",
      "  component: 'AdminAuth',",
      "  ...userLogFields(userId, 'target'),",
      '  ...userLogFields(req.user.id)',
      '});'
    ].join('\n');

    expect(scan(source)).toEqual([]);
  });

  test('Given actors passed through actorLogFields or systemActorFields, When scanned, Then nothing is reported', () => {
    const source = [
      "logger.info('Memory written', {",
      "  component: 'MemoryFile',",
      "  ...actorLogFields(updatedBy, 'author'),",
      '  ...systemActorFields(deletedBy)',
      '});'
    ].join('\n');

    expect(scan(source)).toEqual([]);
  });

  test('Given who rotated or saved something logged in clear, When scanned, Then the key is reported', () => {
    const source = "logger.info('OAuth secret rotated', { clientId, rotatedBy, savedBy: id });";

    expect(scan(source)).toEqual(['1:key:rotatedBy', '1:key:savedBy']);
  });

  test('Given a boolean test or the property names of a user, When scanned, Then nothing is reported', () => {
    const source =
      "logger.debug('x', { hasEmail: !!user.email, kind: typeof user.email, keys: Object.keys(user) });";

    expect(scan(source)).toEqual([]);
  });

  test('Given log calls in comments and strings, When scanned, Then they are ignored', () => {
    const source = [
      '/**',
      " * logger.info('Login', { userId: user.id });",
      ' */',
      "// logger.info('Login', { userId: user.id });",
      'const doc = "logger.info(\'Login\', { userId })";'
    ].join('\n');

    expect(scan(source)).toEqual([]);
  });

  test('Given a regular expression with a backtick before a log call, When scanned, Then the call is still found', () => {
    const source = [
      'const escaped = text.replaceAll(/[`$\\\\]/g, "\\\\$&");',
      "logger.info('Login', { userId });"
    ].join('\n');

    expect(scan(source)).toEqual(['2:key:userId']);
  });

  test('Given the ignore marker with a reason, When scanned, Then that line is not reported', () => {
    const source = [
      "logger.info('audit', {",
      '  // log-identity-ignore: mirror of the audit trail',
      '  actor: { id: entry.actor.id }',
      '});'
    ].join('\n');

    expect(scan(source)).toEqual([]);
  });

  test('Given an object that is not a log call, When scanned, Then it is not reported', () => {
    const source = 'const record = { userId: user.id, email: user.email };\nstore.save(record);';

    expect(scan(source)).toEqual([]);
  });
});

describe('server log calls', () => {
  test('Given every server source file, When scanned, Then no log call writes a raw user identity', () => {
    const files = serverSourceFiles();
    expect(files.length).toBeGreaterThan(100);

    const offenders = files.flatMap(file =>
      findRawIdentityLogFields(fs.readFileSync(file, 'utf8')).map(
        hit => `server/${path.relative(SERVER_DIR, file)}:${hit.line} ${hit.kind} ${hit.name}`
      )
    );

    // Name the user through `...userLogFields(id)` from telemetry/identity.js, or
    // `userLogFields(id, 'target')` for a second person (docs/logging.md).
    expect(offenders).toEqual([]);
  });
});
