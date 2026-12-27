// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The shape of the pages of a text document in the check of a translation. */
import { act, renderHook } from '@testing-library/react';
import { usePageViews } from '../../../client/src/features/translation/hooks/usePageViews';

jest.mock('react-i18next', () => {
  const translation = { t: key => key };
  return { useTranslation: () => translation };
});

/** A PDF of pdf.js with pages of these sizes; `gate` holds back their texts. */
const pdf = (sizes, gate) => ({
  numPages: sizes.length,
  getPage: async number => ({
    getViewport: () => ({ width: sizes[number - 1][0], height: sizes[number - 1][1] }),
    getTextContent: async () => {
      await gate;
      return { items: [] };
    }
  })
});
const TEXTS = [{ id: 1, part: 1, source: 'Hello', text: 'Hallo', findings: [] }];

const show = pages =>
  renderHook(() =>
    usePageViews({
      record: { format: 'docx' },
      pages,
      texts: TEXTS,
      part: 1,
      names: ['One'],
      selectedId: null,
      onTurn: () => {}
    })
  ).result;

test('pages have the shape of the first one until they are read', async () => {
  let open;
  const gate = new Promise(resolve => {
    open = resolve;
  });
  const letter = { document: pdf([[612, 792]], gate), ratio: 792 / 612 };
  // The first page of this one is read with another shape than it was opened with.
  const wide = { document: pdf([[800, 400]], gate), ratio: 1 };
  const result = show({ original: letter, translation: wide });
  expect(result.current.views.original.ratio).toBeCloseTo(792 / 612);
  expect(result.current.views.translation.ratio).toBe(1);
  await act(async () => open());
  expect(result.current.views.translation.ratio).toBe(0.5);
});

test('pages that are not there yet are A4', async () => {
  const none = { document: null, ratio: 9 / 16 };
  const result = show({ original: none, translation: none });
  expect(result.current.views.original.ratio).toBeCloseTo(Math.SQRT2);
});

/** Pages that show these words, one text per page. */
const pagesWith = (...words) => ({
  numPages: words.length,
  getPage: async number => ({
    getViewport: () => ({ width: 600, height: 800 }),
    getTextContent: async () => ({
      items: [{ str: words[number - 1], transform: [1, 0, 0, 1, 60, 700], width: 80, height: 12 }]
    })
  })
});
const showWith = initialProps =>
  renderHook(
    ({ original, translation, texts }) =>
      usePageViews({
        record: { format: 'docx' },
        pages: {
          original: { document: original, ratio: 1 },
          translation: { document: translation, ratio: 1 }
        },
        texts,
        part: 1,
        names: ['One'],
        selectedId: 1,
        onTurn: () => {}
      }),
    { initialProps }
  );

test('a text that stands on no page leaves both pages as they are', async () => {
  const picture = { id: 2, part: 2, source: 'A picture', text: 'Ein Bild', findings: [] };
  const { result } = showWith({
    original: pagesWith('Other', 'Hello', 'More', 'Last'),
    translation: pagesWith('Anderes', 'Mehr', 'Weiter', 'Hallo'),
    texts: [...TEXTS, picture]
  });
  await act(async () => {});
  const pagesOf = ({ original, translation }) => [original.page, translation.page];
  expect(pagesOf(result.current.views)).toEqual([2, 4]);
  await act(async () => result.current.showText(picture));
  expect(pagesOf(result.current.views)).toEqual([2, 4]);
});

test('an edited text is found when the new pages come before the new texts', async () => {
  const original = pagesWith('Hello');
  const { result, rerender } = showWith({
    original,
    translation: pagesWith('Hallo'),
    texts: TEXTS
  });
  await act(async () => {});
  const placesIn = () => result.current.views.translation.places.length;
  expect(placesIn()).toBe(1);
  const fresh = pagesWith('Willkommen');
  rerender({ original, translation: fresh, texts: TEXTS });
  await act(async () => {});
  const edited = [{ ...TEXTS[0], text: 'Willkommen' }];
  rerender({ original, translation: fresh, texts: edited });
  await act(async () => {});
  expect(placesIn()).toBe(1);
  // Edited again: the frame stays until there are new pages.
  rerender({ original, translation: fresh, texts: [{ ...TEXTS[0], text: 'Servus' }] });
  await act(async () => {});
  expect(placesIn()).toBe(1);
});
