// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  emptyRoute,
  linesOf,
  routeIdFrom,
  setLocalized,
  textOfLines,
  toggleIn
} from '../../../client/src/features/admin/utils/modelRoutingForm';

describe('Admin → Models → Routing form helpers', () => {
  it('edits lists one item per line', () => {
    expect(linesOf(' a \n\n b ')).toEqual(['a', 'b']);
    expect(textOfLines(['a', 'b'])).toBe('a\nb');
    expect(toggleIn(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleIn(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('keeps an English text while another language is edited', () => {
    expect(setLocalized(undefined, 'de', 'Programmierung')).toEqual({
      de: 'Programmierung',
      en: 'Programmierung'
    });
    expect(setLocalized({ en: 'Code' }, 'de', 'Programmierung')).toEqual({
      en: 'Code',
      de: 'Programmierung'
    });
  });

  it('keeps English in step while another language is typed, until it differs', () => {
    let text = setLocalized(undefined, 'de', 'N');
    for (const typed of ['Ne', 'Neu', 'Neue Art']) text = setLocalized(text, 'de', typed);
    expect(text).toEqual({ de: 'Neue Art', en: 'Neue Art' });
    text = setLocalized(text, 'en', 'New kind');
    text = setLocalized(text, 'de', 'Neue Art von Anfrage');
    expect(text).toEqual({ de: 'Neue Art von Anfrage', en: 'New kind' });
  });

  it('makes a free id that is never the default route', () => {
    expect(routeIdFrom('Neue Ärt', [])).toBe('neue-art');
    expect(routeIdFrom('Other', [])).toBe('other-2');
    expect(routeIdFrom('Code', ['code', 'code-2'])).toBe('code-3');
  });

  it('starts a new kind with a name and a description', () => {
    expect(emptyRoute('code', 'en', 'Code')).toMatchObject({
      id: 'code',
      name: { en: 'Code' },
      description: { en: 'Code' },
      models: []
    });
  });
});
