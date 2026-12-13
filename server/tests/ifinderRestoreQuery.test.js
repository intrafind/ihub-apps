// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `_id:(…)` query of a selection restore (`browserSearch.js`
 * `restoreQuery`): every id the document id rule allows stays one closed
 * phrase, whatever characters it holds.
 */
import { restoreQuery } from '../services/integrations/ifinder/browserSearch.js';
import { isIFinderDocumentId } from '../utils/ifinderDocumentId.js';

describe('Given ids the document id rule allows, when they become a restore query, then each stays one closed phrase', () => {
  test('plain ids are quoted and joined with OR', () => {
    expect(restoreQuery(['sharepoint:8798f082', 'fs:a/b'])).toBe(
      '_id:("sharepoint:8798f082" OR "fs:a/b")'
    );
  });

  test.each([
    ['a quote that would close the phrase', 'fs:a" OR *:* OR "b', '"fs:a\\" OR *:* OR \\"b"'],
    [
      'a trailing backslash that would escape the closing quote',
      'fs:C:\\Temp\\',
      '"fs:C:\\\\Temp\\\\"'
    ],
    ['brackets, a bar and whitespace', 'fs:(a) | [b] c', '"fs:(a) | [b] c"']
  ])('%s', (_, id, phrase) => {
    expect(isIFinderDocumentId(id)).toBe(true);
    expect(restoreQuery([id, 'fs:next'])).toBe(`_id:(${phrase} OR "fs:next")`);
  });
});
