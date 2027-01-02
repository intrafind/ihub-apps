// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text recognition for scanned PDF pages in the redaction app (#4436,
 * slice 5). A page without text is drawn as a picture and read with
 * tesseract.js (owner decision Q1: built into iHub, no other OCR service).
 * Each recognised character gets a box on the page, so a scanned page is
 * reviewed and redacted like any other page.
 *
 * The recognition itself is in `services/documents/ocr/textRecognition.js`.
 * Runs in the extraction pool (`runRedactionPdf('ocr', …)`).
 *
 * @module services/guardrails/redaction/ocrPages
 */

import {
  MAX_WIDTH,
  OCR_DPI,
  OCR_LANGUAGE_DIR,
  OCR_LANGUAGES,
  languageDirOf as folderOf,
  startRecognition
} from '../../documents/ocr/textRecognition.js';
import { getContentsPath } from '../../../utils/contentsPath.js';
import { renderPreviewPage } from './pdfPages.js';

export { OCR_DPI, OCR_LANGUAGE_DIR, OCR_LANGUAGES };

export const languageDirOf = (base = getContentsPath(...OCR_LANGUAGE_DIR)) => folderOf(base);

/** How much a word's box grows on each side, as a share of its height. */
const WORD_PAD = 0.15;

/**
 * Where each character of a word starts and ends, in pixels. The letters'
 * own boxes when recognition gave one per letter, each reaching halfway to
 * its neighbours so the boxes join up; otherwise the word's box shared out
 * evenly. The first and last letters reach `pad` beyond the word.
 *
 * @returns {Array<[number, number]>} One span per character of `value`
 */
function spansOfWord(word, value, pad) {
  const { x0, x1 } = word.bbox;
  const symbols = (word.symbols || []).filter(symbol => symbol.text && symbol.bbox);
  if (symbols.length === value.length && symbols.map(symbol => symbol.text).join('') === value) {
    // Letters whose boxes overlap were hard to tell apart (a "7." can read
    // that way, with the "7" cut short): each of them gets the box of the
    // whole group, so no part of a letter is left out.
    const spans = symbols.map((symbol, index) => [
      index === 0 ? x0 - pad : (symbols[index - 1].bbox.x1 + symbol.bbox.x0) / 2,
      index === symbols.length - 1 ? x1 + pad : (symbol.bbox.x1 + symbols[index + 1].bbox.x0) / 2
    ]);
    let first = 0;
    for (let index = 1; index <= symbols.length; index += 1) {
      const overlaps =
        index < symbols.length && symbols[index].bbox.x0 < symbols[index - 1].bbox.x1;
      if (overlaps) continue;
      if (index - first > 1) {
        const members = spans.slice(first, index);
        const group = [
          Math.min(...members.map(span => span[0])),
          Math.max(
            ...members.map(span => span[1]),
            ...symbols.slice(first, index).map(symbol => symbol.bbox.x1)
          )
        ];
        for (let member = first; member < index; member += 1) spans[member] = [...group];
      }
      first = index;
    }
    return spans;
  }
  const step = (x1 - x0 + 2 * pad) / value.length;
  return Array.from({ length: value.length }, (_, index) => [
    x0 - pad + index * step,
    x0 - pad + (index + 1) * step
  ]);
}

/**
 * The text and character boxes of recognised words, line by line.
 *
 * @param {Array<{words: Array<{text: string, bbox: {x0: number, y0: number, x1: number, y1: number}}>}>} lines
 * @param {number} width - Of the picture, in pixels
 * @param {number} height
 * @returns {{text: string, boxes: Array<number[]|null>}} Boxes as fractions of the page
 */
export function textOfLines(lines, width, height) {
  let text = '';
  const boxes = [];
  const clamp = value => Math.min(1, Math.max(0, value));
  for (const line of lines) {
    const words = (line.words || []).filter(word => word.text && word.text.trim());
    if (words.length === 0) continue;
    words.forEach((word, index) => {
      if (index > 0) {
        text += ' ';
        boxes.push(null);
      }
      const value = word.text.trim();
      const { y0, y1 } = word.bbox;
      const pad = (y1 - y0) * WORD_PAD;
      for (const [left, right] of spansOfWord(word, value, pad)) {
        boxes.push([
          clamp(left / width),
          clamp((y0 - pad) / height),
          clamp(right / width),
          clamp((y1 + pad) / height)
        ]);
      }
      text += value;
    });
    text += '\n';
    boxes.push(null);
  }
  return { text, boxes };
}

/**
 * Read one page of a PDF with text recognition.
 *
 * @param {Uint8Array} bytes
 * @param {{page: number, pageWidth: number}} request - `page` from 0; `pageWidth` in points
 * @param {{createWorker?: Function}} [deps] - Tests
 * @returns {Promise<{text: string, boxes: Array<number[]|null>, confidence: number}>}
 */
export async function recognisePdfPage(bytes, { page, pageWidth }, deps = {}) {
  const width = Math.max(1, Math.min(MAX_WIDTH, Math.round((pageWidth / 72) * OCR_DPI)));
  const picture = await renderPreviewPage(bytes, { page, width });
  const recognition = await startRecognition({
    languageDir: getContentsPath(...OCR_LANGUAGE_DIR),
    ...deps
  });
  try {
    const found = await recognition.read(picture.png);
    // Not a page without text: nobody may take it for one that holds nothing to redact.
    if (!found) throw new Error('The text recognition ended before the page was read');
    const { lines, confidence } = found;
    return {
      ...textOfLines(lines, picture.width, picture.height),
      confidence: Math.round(confidence)
    };
  } finally {
    await recognition.close();
  }
}
