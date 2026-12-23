// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { headingOf, PART_NAMES } from '../../../../../shared/documentTranslation/translation.js';
import { plainText } from '../../../../../shared/documentTranslation/markers.js';

/** Kinds of text that stand beside the text of a document, not in it. */
const BESIDE = new Set(['header', 'footer', 'footnote', 'altText', 'chart', 'diagram']);

/** The key of a text about the parts of a file: `documentTranslation.slide.done`. */
export const partKey = (format, name) => `documentTranslation.${PART_NAMES[format]}.${name}`;

/** Whether a part of the file is one page of it: a slide, or the page of a PDF. */
export const isPagePerPart = format => format === 'pptx' || format === 'pdf';

/**
 * What the parts of a file are called: slides by number, chapters by their
 * translated heading, sheets by their name.
 *
 * @param {{ format: string, parts: number, partNames?: string[] }} record
 * @param {Object[]} texts - As `GET …/segments` returns them.
 * @param {Function} t
 * @returns {string[]} The first part first.
 */
export function partNamesOf({ format, parts, partNames }, texts, t) {
  if (partNames) return partNames;
  return Array.from({ length: parts }, (_, index) => {
    const number = index + 1;
    if (!isPagePerPart(format)) {
      const heading = headingOf(texts, number);
      if (heading) return plainText(heading.text);
      if (BESIDE.has(texts.find(({ part }) => part === number)?.kind)) {
        return t(partKey(format, 'beside'));
      }
    }
    return t(partKey(format, 'name'), { number });
  });
}
