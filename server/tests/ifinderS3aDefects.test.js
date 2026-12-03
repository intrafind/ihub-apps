// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Defects the slice tester found in S3a (iFinder filter compiler, schemas,
 * snippet segments). Each test states the rule it holds the code to and fails
 * until the code is fixed; once it passes, move it next to its topic
 * (`ifinderHitView.test.js`) and delete this file.
 *
 * D1: a byte order mark becomes a space instead of being removed.
 *   Rule: handover "Decisions taken in S3a" 8 and the `hitView.js` docs:
 *   "Control and format characters (`\p{Cc}`, `\p{Cf}` …) are removed".
 *   U+FEFF is a format character (Cf), but `withoutInvisible` in
 *   `services/integrations/ifinder/hitView.js` first replaces `\s+` with a
 *   space, and JavaScript's `\s` includes U+FEFF, so the character turns into
 *   a visible space before the `\p{Cf}` pass can remove it. A BOM inside a
 *   word (text extracted from a document, or `&#xFEFF;`) then splits the word.
 */
import { teaserToSegments } from '../services/integrations/ifinder/hitView.js';

describe('Given a teaser with a byte order mark (U+FEFF, a format character), when it becomes segments, then the mark is removed like every other format character (D1)', () => {
  test.each([
    ['written as a character', 'Ver﻿träge'],
    ['written as a hexadecimal reference', 'Ver&#xFEFF;träge'],
    ['written as a decimal reference', 'Ver&#65279;träge']
  ])('%s', (_label, html) => {
    expect(teaserToSegments(html)).toEqual([{ text: 'Verträge', match: false }]);
  });

  test('it behaves like the zero-width space next to it', () => {
    expect(teaserToSegments('Ver​träge')).toEqual([{ text: 'Verträge', match: false }]);
    expect(teaserToSegments('Ver﻿träge')).toEqual(teaserToSegments('Ver​träge'));
  });
});
