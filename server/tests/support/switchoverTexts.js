// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Import this in a test that converts exports: it fails the test file when the
 * converter turned a text of the report into a plain string, for example with
 * `join` or a plain template. Such a text can only be English.
 */
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { Message } from '../../../shared/switchover/messages.js';

const places = new Map();

Message.prototype.toString = function toString() {
  const [caller, ...rest] = new Error().stack
    .split('\n')
    .slice(2)
    .filter(
      line => !line.includes('/switchover/messages.js') && !/ at (Array|String)\./.test(line)
    );
  // `plainText` is the way to ask for the English text on purpose.
  if (/\/shared\/switchover\/|\/switchOver\//.test(caller ?? '') && !/plainText/.test(caller)) {
    places.set(caller.trim(), [this.pattern, ...rest.slice(0, 2)].join('\n'));
  }
  return this.in('en');
};

after(() => {
  assert.deepEqual([...places], [], 'texts of the report that lost their translation');
});
