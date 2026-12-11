// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The table cells of the walkthrough job summary (`tests/walkthrough/summary.mjs`):
 * a screen title or a video caption must stay inside its cell.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const walkthrough = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../tests/walkthrough'
);
const { cell } = await import(path.join(walkthrough, 'summary.mjs'));

describe('walkthrough summary: table cells', () => {
  it('escapes a pipe so it stays inside the cell', () => {
    assert.equal(cell('a | b'), 'a \\| b');
  });

  it('escapes a backslash before a pipe, so the pipe stays escaped', () => {
    // Without the backslash escaped, `a\|b` would become `a\\|b`: an escaped
    // backslash followed by a bare pipe, which ends the cell.
    assert.equal(cell('a\\|b'), 'a\\\\\\|b');
  });

  it('turns line breaks into spaces and missing text into an empty cell', () => {
    assert.equal(cell('one\r\ntwo\nthree'), 'one two three');
    assert.equal(cell(undefined), '');
    assert.equal(cell(3), '3');
  });
});
