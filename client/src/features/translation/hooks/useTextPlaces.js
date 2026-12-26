// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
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
 * Where the texts stand on the pages of a PDF. They are looked for when new
 * pages are there: a text that was just edited keeps its old place until then.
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
  const textsRef = useRef(texts);
  useEffect(() => {
    textsRef.current = texts;
  });

  useEffect(() => {
    if (!isEnabled || !document) return undefined;
    const abort = new AbortController();
    readPages(document, abort.signal)
      .then(pages => {
        if (abort.signal.aborted) return;
        const wanted = textsRef.current.map(text => ({ id: text.id, text: text[side] }));
        setFound({
          places: findTexts(pages, wanted),
          ratios: pages.map(({ width, height }) => height / width)
        });
      })
      // Without places the pages can still be turned by hand.
      .catch(() => {});
    return () => abort.abort();
  }, [document, side, isEnabled]);

  return found;
}
