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
const TEXTS = [{ id: 1, part: 1, source: 'Hello', text: 'Hallo' }];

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
