// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Specs for scripts/check-lockfiles.js — the CI check that fails when a package-lock.json is out
 * of date in a way `npm ci` accepts and `npm install` rewrites.
 *
 * Run: node --test server/tests/check-lockfiles.test.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { findLockfileProblems } from '../../scripts/check-lockfiles.js';

const manifest = {
  version: '1.2.3',
  dependencies: { a: '^1.0.0' },
  devDependencies: { b: '^2.0.0' },
  optionalDependencies: { c: '3.0.0' },
  engines: { node: '>=26.0.0' }
};

function lockFor(overrides = {}, version = '1.2.3') {
  return { version, packages: { '': { ...structuredClone(manifest), ...overrides } } };
}

test('a matching lockfile has no problems', () => {
  assert.deepEqual(findLockfileProblems(manifest, lockFor()), []);
});

test('a package that is both a dependency and optional is expected only as optional', () => {
  const both = { ...manifest, dependencies: { a: '^1.0.0', c: '3.0.0' } };
  assert.deepEqual(findLockfileProblems(both, lockFor()), []);
});

test('an old version is reported for both places that hold it', () => {
  const problems = findLockfileProblems(manifest, lockFor({ version: '1.2.2' }, '1.2.2'));
  assert.equal(problems.length, 2);
  assert.match(problems[0], /lockfile has 1\.2\.2, package\.json has 1\.2\.3/);
});

test('an optional dependency also listed as a normal one is reported', () => {
  const lock = lockFor({ dependencies: { a: '^1.0.0', c: '3.0.0' } });
  assert.deepEqual(findLockfileProblems(manifest, lock), [
    'dependencies c: lockfile has 3.0.0, package.json has nothing'
  ]);
});

test('a missing dependency and a different range are reported', () => {
  const lock = lockFor({ dependencies: {}, devDependencies: { b: '^2.1.0' } });
  assert.deepEqual(findLockfileProblems(manifest, lock), [
    'dependencies a: lockfile has nothing, package.json has ^1.0.0',
    'devDependencies b: lockfile has ^2.1.0, package.json has ^2.0.0'
  ]);
});
