// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { findTexts } from '../utils/textPlaces';

const NONE = { places: new Map(), ratios: [] };

async function readPages(document, signal) {
  const pages = [];
  for (let number = 1; number <= document.numPages && !signal.aborted; number += 1) {
    const page = await document.getPage(number);
    const { width, height } = page.getViewport({ scale: 1 });
    pages.push({ width, height, items: (await page.getTextContent()).items });
  }
  return pages;
}

/**
 * Where the texts stand on the pages of a PDF. New pages and the texts they
 * show arrive one after the other, so the texts are looked for again when either
 * is new. A text that was just edited is not on the old pages: it keeps its place.
 *
 * @param {Object|null} document - Of pdf.js.
 * @param {Object[]} texts - In the order of the file.
 * @param {'source'|'text'} side - Which words the pages show.
 * @param {boolean} isEnabled
 * @returns {{ places: Map<number, { page: number, box: number[] }>, ratios: number[] }}
 *   `ratios`: height by width of each page.
 */
export function useTextPlaces(document, texts, side, isEnabled) {
  const [found, setFound] = useState(NONE);
  const [pages, setPages] = useState(null);

  useEffect(() => {
    if (!isEnabled || !document) return undefined;
    const abort = new AbortController();
    readPages(document, abort.signal)
      .then(read => {
        if (!abort.signal.aborted) setPages(read);
      })
      // Without places the pages can still be turned by hand.
      .catch(() => {});
    return () => abort.abort();
  }, [document, isEnabled]);

  useEffect(() => {
    if (!pages) return;
    const places = findTexts(
      pages,
      texts.map(text => ({ id: text.id, text: text[side] }))
    );
    setFound(before => {
      const kept = before.pages === pages ? before.places : [];
      return {
        pages,
        places: new Map([...kept, ...places]),
        ratios: pages.map(({ width, height }) => height / width)
      };
    });
  }, [pages, texts, side]);

  return found;
}
