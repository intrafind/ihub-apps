// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text recognition for scanned PDF pages in the redaction app (#4436,
 * slice 5). A page without text is drawn as a picture and read with
 * tesseract.js (owner decision Q1: built into iHub, no other OCR service).
 * Each recognised character gets a box on the page, so a scanned page is
 * reviewed and redacted like any other page.
 *
 * The language data ships with iHub (`@tesseract.js-data/*`, the small
 * "best_int" models) and is read from disk: nothing is downloaded, so this
 * works without internet access. Runs in the extraction pool
 * (`runRedactionPdf('ocr', …)`).
 *
 * @module services/guardrails/redaction/ocrPages
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { threadId } from 'node:worker_threads';
import { renderPreviewPage } from './pdfPages.js';
import { getContentsPath } from '../../../utils/contentsPath.js';

const require = createRequire(import.meta.url);

/** The languages a page is read in. */
export const OCR_LANGUAGES = Object.freeze(['eng', 'deu']);

/** The resolution a page is drawn at for reading. */
export const OCR_DPI = 300;

/** The widest picture of a page that is read, in pixels (a poster stays readable in memory). */
const MAX_WIDTH = 5000;

/** How much a word's box grows on each side, as a share of its height. */
const WORD_PAD = 0.15;

/** Where the folder with the language files is built, under iHub's own data. */
export const OCR_LANGUAGE_DIR = ['data', 'tmp', 'ocr-languages'];

let languageDir = null;

/**
 * One folder with the language files, as tesseract.js wants them: links to
 * the files of the installed data packages, or copies where links fail. It
 * lives in iHub's data folder, which is writable wherever iHub runs (also
 * with a read-only root file system); the system's temp folder only when
 * that fails.
 *
 * @param {string} [base] - Tests
 */
export function languageDirOf(base = getContentsPath(...OCR_LANGUAGE_DIR)) {
  if (languageDir && fs.existsSync(languageDir)) return languageDir;
  for (const dir of [base, path.join(os.tmpdir(), 'ihub-ocr-languages')]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (const language of OCR_LANGUAGES) {
        const file = `${language}.traineddata.gz`;
        const source = require.resolve(`@tesseract.js-data/${language}/4.0.0_best_int/${file}`);
        const target = path.join(dir, file);
        if (fs.existsSync(target) && fs.statSync(target).size === fs.statSync(source).size)
          continue;
        // Made under a name of its own, then renamed into place: another
        // thread doing the same at once never sees half a file.
        const own = `${target}.${process.pid}-${threadId}`;
        fs.rmSync(own, { force: true });
        try {
          fs.symlinkSync(source, own);
        } catch {
          fs.copyFileSync(source, own);
        }
        fs.renameSync(own, target);
      }
      languageDir = dir;
      return dir;
    } catch {
      // Not writable: the next place.
    }
  }
  throw new Error('No writable folder for the language data of text recognition');
}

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
  const createWorker = deps.createWorker ?? (await import('tesseract.js')).default.createWorker;
  const { OEM } = await import('tesseract.js').then(module => module.default);
  const worker = await createWorker([...OCR_LANGUAGES], OEM.LSTM_ONLY, {
    langPath: languageDirOf(),
    gzip: true,
    cacheMethod: 'none',
    logger: () => {},
    errorHandler: () => {}
  });
  try {
    const { data } = await worker.recognize(picture.png, {}, { blocks: true });
    const lines = (data.blocks || []).flatMap(block =>
      (block.paragraphs || []).flatMap(paragraph => paragraph.lines || [])
    );
    return {
      ...textOfLines(lines, picture.width, picture.height),
      confidence: Math.round(data.confidence ?? 0)
    };
  } finally {
    await worker.terminate();
  }
}
