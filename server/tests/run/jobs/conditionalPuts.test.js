// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * No state of a job, an event or a workflow definition is changed by a `put`
 * with an etag string (claim by create, section 2.8 of the implementation
 * plan): such a put is compared under an advisory lease that a stalled writer
 * outlives, and its write then replaces whatever the next writer stored.
 * Exclusive decisions are a create-only write (`etag: null`); state of one
 * holder is a plain write into its own document.
 *
 * This test reads the code under the directories that keep such state and
 * fails on an `etag` that is not `null`, apart from the allow-list below, in
 * which every entry names its file and why a lost write is harmless there.
 *
 * Run: node --test server/tests/run/jobs/conditionalPuts.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Directories whose state is changed by claim by create only. */
export const GUARDED_DIRS = Object.freeze([
  'services/run/jobs',
  'services/run/events',
  'services/workflow/v2'
]);

/**
 * Files (relative to `server/`) that may pass an etag string, each with the
 * reason a lost or repeated write is harmless there. Empty: nothing needs one.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const ALLOWED_CONDITIONAL_PUTS = Object.freeze({});

/** Comments removed, so a sentence about etags is not code. */
function withoutComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/**
 * The places in a source text that hand an etag other than `null` to a call:
 * `etag: <anything but null>` and the shorthand `{ etag }`.
 *
 * @param {string} source
 * @returns {string[]} The matched snippets
 */
export function conditionalEtags(source) {
  const code = withoutComments(source);
  const found = [];
  for (const match of code.matchAll(/\betag\s*:\s*([^,}\n]+)/g)) {
    if (match[1].trim() !== 'null') found.push(match[0].trim());
  }
  for (const match of code.matchAll(/[{,]\s*etag\s*(?=[,}])/g)) found.push(match[0].trim());
  return found;
}

function sourceFiles(dir) {
  const absolute = path.join(serverDir, dir);
  if (!fs.existsSync(absolute)) return [];
  return fs
    .readdirSync(absolute, { recursive: true })
    .filter(name => /\.(c|m)?js$/.test(String(name)))
    .map(name => path.join(dir, String(name)));
}

describe('conditional puts under the claim-by-create directories', () => {
  it('finds the patterns it is meant to find', () => {
    assert.deepEqual(conditionalEtags('put(ns, key, data, { etag: doc.etag })'), [
      'etag: doc.etag'
    ]);
    assert.deepEqual(conditionalEtags('put(ns, key, data, { ownerId, etag })'), [', etag']);
    assert.deepEqual(conditionalEtags('put(ns, key, data, { etag: null, ownerId })'), []);
    assert.deepEqual(conditionalEtags('// a put with { etag: current } is not used here'), []);
  });

  it('has none outside the allow-list', () => {
    const offending = {};
    for (const dir of GUARDED_DIRS) {
      for (const file of sourceFiles(dir)) {
        if (Object.hasOwn(ALLOWED_CONDITIONAL_PUTS, file)) continue;
        const found = conditionalEtags(fs.readFileSync(path.join(serverDir, file), 'utf8'));
        if (found.length > 0) offending[file] = found;
      }
    }
    assert.deepEqual(offending, {});
    assert.ok(sourceFiles('services/run/jobs').length >= 4, 'the job store is read');
  });

  it('gives every allowed file a reason', () => {
    for (const [file, reason] of Object.entries(ALLOWED_CONDITIONAL_PUTS)) {
      assert.ok(typeof reason === 'string' && reason.trim().length >= 20, file);
      assert.ok(fs.existsSync(path.join(serverDir, file)), `${file} no longer exists`);
    }
  });
});
