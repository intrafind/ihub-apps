// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isPagePerPart } from '../utils/parts';
import { placesOf } from '../utils/places';
import { useTextPlaces } from './useTextPlaces';

const A4_RATIO = Math.SQRT2;

/**
 * Slide 3 is page 3 in both files, and the file says where its texts stand. A
 * translated text of a PDF can take more room than the original: there it is
 * looked for on its page.
 */
function slideViews({ pages, found, texts, part, names, selectedId }) {
  const own = texts.filter(text => text.part === part);
  const viewOf = side => ({
    page: part,
    name: names[part - 1],
    ratio: found[side].ratios[part - 1] || pages[side].ratio,
    places: placesOf(
      own.map(text => {
        const place = side === 'translation' && found.translation.places.get(text.id);
        return place && place.page === part && text.box ? { ...text, box: place.box } : text;
      }),
      selectedId
    )
  });
  return { original: viewOf('original'), translation: viewOf('translation') };
}

/**
 * Which page of the original and of the translation stand beside each other.
 *
 * In a text document the translation can be longer: the same words are on
 * another page. Then the page with the chosen text is shown on both sides.
 *
 * @param {Object} params
 * @param {{ format: string }} params.record
 * @param {{ original: Object, translation: Object }|null} params.pages - From `usePages`.
 * @param {Object[]} params.texts
 * @param {number} params.part - The slide or chapter that is shown.
 * @param {string[]} params.names - Of the parts.
 * @param {number|null} params.selectedId
 * @param {(part: number) => void} params.onTurn - A page of another part was opened.
 * @returns {{ views: Object|null, pager: Object|undefined, showText: (text: Object) => void }}
 */
export function usePageViews({ record, pages, texts, part, names, selectedId, onTurn }) {
  const { t } = useTranslation();
  const hasSlides = isPagePerPart(record.format);
  const isSearched = !hasSlides || record.format === 'pdf';
  const found = {
    original: useTextPlaces(pages?.original.document, texts, 'source', isSearched),
    translation: useTextPlaces(pages?.translation.document, texts, 'text', isSearched)
  };
  const [shown, setShown] = useState(() => ({
    textId: texts.find(text => text.part === part)?.id,
    page: 1
  }));
  if (!pages) return { views: null, showText: () => {} };
  if (hasSlides) {
    return {
      views: slideViews({ pages, found, texts, part, names, selectedId }),
      showText: () => {}
    };
  }

  // Until every page is read, all have the shape of the first one.
  const ratioOf = side => (pages[side].document ? pages[side].ratio : A4_RATIO);
  const totalOf = side => pages[side].document?.numPages || 1;
  const pageOf = side => found[side].places.get(shown.textId)?.page;
  const inTranslation = Math.min(
    (!shown.isTurned && pageOf('translation')) || shown.page,
    totalOf('translation')
  );
  const inOriginal =
    pageOf('original') || Math.min(shown.originalPage || inTranslation, totalOf('original'));
  const viewOf = (side, page) => ({
    page,
    name: t('documentTranslation.pictures.pageOf', { number: page, total: totalOf(side) }),
    ratio: found[side].ratios[page - 1] || ratioOf(side),
    places: placesOf(
      texts.flatMap(text => {
        const place = found[side].places.get(text.id);
        return place?.page === page ? [{ ...text, box: place.box }] : [];
      }),
      selectedId
    )
  });
  return {
    views: {
      original: viewOf('original', inOriginal),
      translation: viewOf('translation', inTranslation)
    },
    pager: {
      total: totalOf('translation'),
      onPage(page) {
        const first = texts.find(({ id }) => found.translation.places.get(id)?.page === page);
        setShown({ page, textId: first?.id, isTurned: true });
        if (first && first.part !== part) onTurn(first.part);
      }
    },
    // A text that is on no page, such as the description of a picture, leaves both pages as they are.
    showText: text =>
      text && setShown({ page: inTranslation, originalPage: inOriginal, textId: text.id })
  };
}
