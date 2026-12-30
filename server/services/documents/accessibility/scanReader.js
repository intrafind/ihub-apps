// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `readScan` of `repairPdf` for the server: draws a scanned page and reads it
 * with the text recognition that ships with iHub. Nothing leaves the machine.
 *
 * One recognition reads all pages of a file. It starts with the first scan, so
 * a file without scans pays nothing.
 *
 * @module services/documents/accessibility/scanReader
 */
import { MAX_WIDTH, OCR_DPI, startRecognition } from '../ocr/textRecognition.js';
import { usePdfium } from './engine/readDocument.js';
import { mainLanguage } from './engine/structure/language.js';

/** Recognition is this sure of a word that is taken as it is, of 100. */
const SURE = 60;
/** What looks like a word is better than a gap, on a line that is read well otherwise. */
const LIKELY = 20;
const LEAST_LETTERS = 20;
/** Share of the letters that must be in words worth keeping, or it is a picture, not a text. */
const LEAST_SHARE = 0.5;
const LONGEST_SIDE = 7000;

const WORD = /^[(„"‚'»]*\p{L}[\p{L}\-/]+[)“"‘'«.,;:!?]*$/u;
const HAS_SENSE = /[\p{L}\p{N}]/u;
const SIGN = /^([-–—•&§+=%€$*/]|\.{2,})$/;
/** The dots of a table of contents. Recognition makes letters of them. */
const LEADERS = /[.…·]{4,}.*$/;

const lettersIn = words =>
  words.reduce((sum, { text }) => sum + (text.match(/[\p{L}\p{N}]/gu)?.length || 0), 0);

/** A word without the dots behind it; its box ends with it. */
function withoutLeaders(word) {
  const text = word.text.replace(LEADERS, '');
  if (text === word.text) return word;
  const { x0, x1, y0, y1 } = word.bbox;
  // Dots take about half the room of a letter.
  const dots = (word.text.length - text.length) / 2;
  const right = x0 + ((x1 - x0) * text.length) / (text.length + dots);
  const isWord = WORD.test(text) && text.length > 3;
  return {
    text,
    confidence: isWord ? Math.max(word.confidence, SURE) : word.confidence,
    bbox: { x0, x1: right, y0, y1 }
  };
}

/** The box of a word without letters that a speck of dirt made higher than its line. */
function cleanBox({ bbox, symbols = [] }, { rowAttributes } = {}) {
  const most = 1.1 * (rowAttributes?.rowHeight || Infinity);
  if (bbox.y1 - bbox.y0 <= most) return bbox;
  const good = symbols.filter(({ bbox: own }) => own && own.y1 - own.y0 <= most);
  if (!good.length) return bbox;
  return {
    ...bbox,
    y0: Math.min(...good.map(({ bbox: own }) => own.y0)),
    y1: Math.max(...good.map(({ bbox: own }) => own.y1))
  };
}

const EIGHT = /^(\(?)(8|88)$/;
const NUMBER = /^\d+[a-z]?,?$/;
/** `Abs. 1`, `Satz 2`, `Nr. 3`, `BGB`, `VwGO`: what stands behind the number of a paragraph of a law. */
const LAW = /^(der|des|Abs|Absatz|Satz|Nr|Nrn|Buchst|ff?)\b|^[A-Z][A-Za-z]*[A-Z]{1,}[A-Za-z]*\b/;

/**
 * The German data reads `§` as `8`. `8 100 Abs. 1` is no number anybody writes,
 * so there the sign is put back; anywhere else the 8 stays.
 */
function withParagraphSigns(words) {
  words.forEach((word, at) => {
    const [, open, eights] = EIGHT.exec(word.text) || [];
    if (!eights || !NUMBER.test(words[at + 1]?.text || '')) return;
    let next = at + 2;
    while (next < at + 7 && NUMBER.test(words[next]?.text || '')) next += 1;
    if (LAW.test(words[next]?.text || '')) word.text = open + '§'.repeat(eights.length);
  });
}

/**
 * The words worth keeping. Recognition finds letters in stamps, lines and
 * photos too, and is not sure of them.
 *
 * @param {Object[]} lines - From `startRecognition().read`.
 * @returns {{ lines: Object[], confidence: number }|null} Null for a page that is no text.
 */
export function goodWords(lines) {
  let all = 0;
  const kept = [];
  for (const line of lines) {
    const words = (line.words || [])
      .filter(({ text }) => text?.trim())
      .map(word => withoutLeaders({ ...word, text: word.text.trim(), bbox: cleanBox(word, line) }));
    all += lettersIn(words);
    const sure = words.filter(({ text, confidence }) => confidence >= SURE && HAS_SENSE.test(text));
    if (!sure.length) continue;
    const isGood = lettersIn(sure) > 0.6 * lettersIn(words) && lettersIn(sure) > 3;
    // Next to letters nobody can read, only what cannot be chance.
    const isPlain = ({ text, confidence }) =>
      text.length > 3 || (confidence >= 90 && /\d/.test(text));
    const own = words.filter(
      word =>
        (sure.includes(word) && (isGood || isPlain(word))) ||
        (isGood &&
          (SIGN.test(word.text)
            ? word.confidence >= SURE
            : word.confidence >= LIKELY && WORD.test(word.text)))
    );
    if (own.length) kept.push({ words: own });
  }
  const words = kept.flatMap(line => line.words);
  withParagraphSigns(words);
  const letters = lettersIn(words);
  if (letters < LEAST_LETTERS || letters < LEAST_SHARE * all) return null;
  // Single letters all over the page are the grain of a photo.
  if (lettersIn(words.filter(({ text }) => text.length > 2)) < 0.6 * letters) return null;
  const sum = words.reduce((total, word) => total + word.confidence * lettersIn([word]), 0);
  return { lines: kept, confidence: sum / letters, letters };
}

/** A grey picture as a file recognition can read. */
const pictureFile = ({ width, height, data }) =>
  Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), data]);

/** The picture turned clockwise by quarters, at `1/step` of its size. */
export function turned({ width, height, data }, quarters, step = 1) {
  const [w, h] = [Math.floor(width / step), Math.floor(height / step)];
  const isLying = quarters % 2 === 1;
  const out = { width: isLying ? h : w, height: isLying ? w : h, data: Buffer.alloc(w * h) };
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [toX, toY] =
        quarters === 1
          ? [h - 1 - y, x]
          : quarters === 2
            ? [w - 1 - x, h - 1 - y]
            : quarters === 3
              ? [y, w - 1 - x]
              : [x, y];
      let sum = 0;
      for (let row = 0; row < step; row += 1) {
        for (let column = 0; column < step; column += 1) {
          sum += data[(y * step + row) * width + x * step + column];
        }
      }
      out.data[toY * out.width + toX] = sum / (step * step);
    }
  }
  return out;
}

/** A box of the turned picture in the picture as it was. */
export function turnedBack({ x0, y0, x1, y1 }, quarters, { width, height }) {
  if (quarters === 1) return { x0: y0, y0: height - x1, x1: y1, y1: height - x0 };
  if (quarters === 2) return { x0: width - x1, y0: height - y1, x1: width - x0, y1: height - y0 };
  if (quarters === 3) return { x0: width - y1, y0: x0, x1: width - y0, y1: x1 };
  return { x0, y0, x1, y1 };
}

/** @returns {(box: Object) => number[]} From pixels of the picture to points of the page. */
function placesOn(module, page, { width, height }) {
  return ({ x0, y0, x1, y1 }) => {
    const at = module.wasmExports.malloc(16);
    try {
      const point = (x, y) => {
        module._FPDF_DeviceToPage(
          page.pageIdx,
          0,
          0,
          width,
          height,
          0,
          Math.round(x),
          Math.round(y),
          at,
          at + 8
        );
        return new Float64Array(module.HEAPU8.slice(at, at + 16).buffer);
      };
      const [[left, top], [right, bottom]] = [point(x0, y0), point(x1, y1)];
      return [
        Math.min(left, right),
        Math.min(top, bottom),
        Math.max(left, right),
        Math.max(top, bottom)
      ];
    } finally {
      module.wasmExports.free(at);
    }
  };
}

/**
 * @param {Object} [options]
 * @param {number} [options.budgetMs] - Time for all pages of the file. Pages after it are not read
 *   and stay on the list of a person; the file is repaired all the same.
 * @param {string} [options.languageDir] - Where the language files are put together.
 * @param {Function} [options.start] - Tests
 * @returns {{ readScan: Function, close: () => Promise<void>, stats: { read: number, empty: number,
 *   skipped: number, failed: number, error: string|null } }} `close` it when the file is done.
 */
export function createScanReader({
  budgetMs = Infinity,
  languageDir,
  start = startRecognition
} = {}) {
  const stats = { read: 0, empty: 0, skipped: 0, failed: 0, error: null };
  let recognition = null;
  let language = null;
  let opened = null;
  let spent = 0;

  async function use(wanted) {
    if (language === wanted) return;
    await recognition?.close();
    recognition = null;
    // One language at a time: with two at once "ü" and "ö" come out as "ii" and "d".
    recognition = await start({ languages: [wanted], languageDir });
    language = wanted;
  }

  async function documentOf(bytes) {
    if (opened?.bytes !== bytes) {
      opened?.document.destroy();
      opened = null;
      const library = await usePdfium();
      const document = await library.loadDocument(new Uint8Array(bytes));
      opened = { bytes, document, module: library.module };
    }
    return opened;
  }

  async function readPicture(picture) {
    const { lines } = await recognition.read(pictureFile(picture));
    return goodWords(lines);
  }

  /** A sheet that was laid on the scanner sideways or upside down. */
  async function readTurned(picture) {
    let best = null;
    for (const quarters of [1, 3, 2]) {
      const good = await readPicture(turned(picture, quarters, 2));
      if (good && good.letters > (best?.letters || 0)) best = { quarters, letters: good.letters };
      if (good?.confidence > 85) break;
    }
    if (!best) return null;
    const good = await readPicture(turned(picture, best.quarters));
    return good && { ...good, quarters: best.quarters };
  }

  async function read({ page: index, bytes, language: wanted }) {
    const { document, module } = await documentOf(bytes);
    const page = document.getPage(index);
    const { originalWidth, originalHeight } = page.getOriginalSize();
    const picture = await page.render({
      scale: Math.min(
        OCR_DPI / 72,
        MAX_WIDTH / originalWidth,
        LONGEST_SIDE / Math.max(originalWidth, originalHeight)
      ),
      colorSpace: 'Gray',
      render: 'bitmap'
    });
    if (!recognition) await use(/^en/i.test(wanted || '') ? 'eng' : 'deu');
    let good = await readPicture(picture);
    if (good) {
      const found = mainLanguage(
        good.lines.map(({ words }) => words.map(({ text }) => text).join(' ')).join('\n')
      );
      const better = { en: 'eng', de: 'deu' }[found];
      if (better && better !== language) {
        await use(better);
        good = (await readPicture(picture)) || good;
      }
    } else good = await readTurned(picture);
    if (!good) return null;
    const { quarters = 0 } = good;
    const placeOf = placesOn(module, page, picture);
    const rotation = module._FPDFPage_GetRotation(page.pageIdx);
    return {
      turn: (rotation + quarters) % 4,
      confidence: Math.round(good.confidence),
      lines: good.lines.map(({ words }) => ({
        words: words.map(({ text, confidence, bbox }) => ({
          text,
          confidence: Math.round(confidence),
          box: placeOf(turnedBack(bbox, quarters, picture))
        }))
      }))
    };
  }

  return {
    stats,
    async readScan(request) {
      if (spent >= budgetMs || stats.failed) {
        stats.skipped += 1;
        return null;
      }
      const since = performance.now();
      try {
        const found = await read(request);
        stats[found ? 'read' : 'empty'] += 1;
        return found;
      } catch (error) {
        // Without recognition the file is still repaired; its scans wait for a person.
        stats.failed += 1;
        stats.error = error?.name || 'Error';
        return null;
      } finally {
        spent += performance.now() - since;
      }
    },
    async close() {
      opened?.document.destroy();
      opened = null;
      await recognition?.close();
      recognition = null;
      language = null;
    }
  };
}
