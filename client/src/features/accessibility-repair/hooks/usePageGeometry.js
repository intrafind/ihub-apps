// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { placeInViewport } from '../utils/pageBox';

/**
 * The size of a page and where its places are, from pdf.js, which knows its rotation and its crop.
 *
 * @param {Object|null} document - Of pdf.js.
 * @param {number} number - From 1.
 * @returns {{ ratio: number, placeOf: (box: number[]) => Object }|null} `placeOf` turns a box in
 *   PDF points into `left`, `top`, `width` and `height` in percent of the picture.
 */
export function usePageGeometry(document, number) {
  const [geometry, setGeometry] = useState(null);
  useEffect(() => {
    if (!document) return undefined;
    let isOver = false;
    document
      .getPage(number)
      .then(page => {
        if (isOver) return;
        const viewport = page.getViewport({ scale: 1 });
        setGeometry({
          document,
          number,
          ratio: viewport.height / viewport.width,
          placeOf: box => {
            const place = placeInViewport(viewport, box);
            return {
              left: `${(100 * place.left) / viewport.width}%`,
              top: `${(100 * place.top) / viewport.height}%`,
              width: `${(100 * place.width) / viewport.width}%`,
              height: `${(100 * place.height) / viewport.height}%`
            };
          }
        });
      })
      .catch(() => {});
    return () => {
      isOver = true;
    };
  }, [document, number]);
  return geometry?.document === document && geometry?.number === number ? geometry : null;
}
