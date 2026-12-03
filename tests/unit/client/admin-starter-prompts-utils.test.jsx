// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  emptyStarterPrompt,
  sanitizeLocalized,
  starterPromptsFromServer
} from '../../../client/src/features/admin/utils/starterPrompts';

/**
 * The starter-prompt rows of the integration settings pages. Their `_id`s are
 * React keys made without crypto.randomUUID, which plain-HTTP pages lack.
 */

let originalRandomUUID;
beforeEach(() => {
  originalRandomUUID = globalThis.crypto?.randomUUID;
  if (globalThis.crypto) globalThis.crypto.randomUUID = undefined;
});
afterEach(() => {
  if (globalThis.crypto) globalThis.crypto.randomUUID = originalRandomUUID;
});

test('sanitizeLocalized keeps only string entries of a plain object', () => {
  expect(sanitizeLocalized({ en: 'Hi', de: 3, fr: null })).toEqual({ en: 'Hi' });
  expect(sanitizeLocalized(['x'])).toEqual({});
  expect(sanitizeLocalized(null)).toEqual({});
});

test('emptyStarterPrompt gives a fresh key without crypto.randomUUID', () => {
  const a = emptyStarterPrompt();
  const b = emptyStarterPrompt();
  expect(a).toEqual({ _id: expect.any(String), title: {}, message: {} });
  expect(a._id).not.toBe(b._id);
});

test('starterPromptsFromServer keys each row and sanitizes its texts', () => {
  const rows = starterPromptsFromServer([
    { title: { en: 'T' }, message: { en: 'M', de: 1 } },
    null
  ]);
  expect(rows).toEqual([
    { _id: expect.any(String), title: { en: 'T' }, message: { en: 'M' } },
    { _id: expect.any(String), title: {}, message: {} }
  ]);
  expect(rows[0]._id).not.toBe(rows[1]._id);
  expect(starterPromptsFromServer(undefined)).toEqual([]);
});
