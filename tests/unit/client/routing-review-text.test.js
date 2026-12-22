// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { textSegments } from '../../../client/src/features/admin/utils/routingReviewText';

/** The admin's view of a shared chat marks where the detectors found something. */
describe('textSegments', () => {
  it('splits a text into plain and marked pieces', () => {
    expect(textSegments('Pay DE02 now', [{ start: 4, end: 8, kind: 'iban' }])).toEqual([
      { text: 'Pay ' },
      { text: 'DE02', kind: 'iban' },
      { text: ' now' }
    ]);
  });

  it('merges overlaps, cuts ranges to the text and ignores broken ones', () => {
    expect(
      textSegments('abcdef', [
        { start: 3, end: 99, kind: 'email' },
        { start: 1, end: 4, kind: 'iban' },
        { start: 'x', end: 2 },
        { start: 5, end: 5, kind: 'phone' }
      ])
    ).toEqual([{ text: 'a' }, { text: 'bcd', kind: 'iban' }, { text: 'ef', kind: 'email' }]);
  });

  it('returns the whole text without ranges', () => {
    expect(textSegments('plain', undefined)).toEqual([{ text: 'plain' }]);
    expect(textSegments(null, [])).toEqual([]);
  });
});
