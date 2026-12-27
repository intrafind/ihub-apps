// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PDF jobs of the redaction app (#4436), on the main thread: the layout the
 * pool read (`pdfPages.js`) as one text with a box per character, the boxes a
 * finding covers, and the result PDF built from the drawn pages.
 *
 * The text of all pages is joined with a line break, so a PDF is reviewed
 * and searched like a text file: the engines, "every occurrence" and the
 * check of the result work on offsets in that text. Each offset has the box
 * of its character on its page (or none, for a break pdfium added).
 *
 * The result is pictures only: every page is drawn with the boxes burned in,
 * and nothing of the original (text, fonts, form fields, annotations,
 * metadata, attachments, scripts) is copied into it.
 *
 * @module services/guardrails/redaction/pdfDocument
 */
import {
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  StandardFonts,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  drawObject
} from 'pdf-lib';

/** Box corners are stored as whole numbers of this grid (fractions of a page). */
const BOX_GRID = 60000;
/** A character without a box. */
const NO_BOX = 0xffff;
/** A page with fewer characters than this has no text layer worth reading (a scan). */
const SCANNED_BELOW = 3;
/**
 * A page whose pictures cover at least this share of it, and that has fewer
 * characters than `STAMPED_BELOW`, is a scan with a few words stamped on it
 * (a fax header, a page number, a filing stamp): its text is in the picture.
 */
const PICTURE_PAGE = 0.6;
const STAMPED_BELOW = 200;

/**
 * Whether a page's text is mostly in pictures, so the search cannot see it.
 * A page whose text was read with text recognition is not: its text is now
 * the text of the picture.
 */
export function isScannedPage({ text, imageShare = 0, ocr = false }) {
  if (ocr) return false;
  const visible = text.replace(/\s/gu, '').length;
  return visible < SCANNED_BELOW || (imageShare >= PICTURE_PAGE && visible < STAMPED_BELOW);
}

/**
 * Join the pages of a layout into one text.
 *
 * @param {{pages: Array<{width: number, height: number, text: string, boxes: Array<number[]|null>,
 *   imageShare?: number}>}} layout
 * @returns {{text: string, pages: Array<{width: number, height: number, start: number, end: number, scanned: boolean}>, boxes: Uint16Array}}
 *   `boxes`: four corners per offset of `text`, `NO_BOX` where there is none
 */
export function joinLayout(layout) {
  const parts = [];
  const pages = [];
  let length = 0;
  for (const [index, page] of layout.pages.entries()) {
    if (index > 0) length += 1;
    pages.push({
      width: page.width,
      height: page.height,
      start: length,
      end: length + page.text.length,
      scanned: isScannedPage(page),
      ...(page.ocr ? { ocr: true } : {})
    });
    parts.push(page.text);
    length += page.text.length;
  }
  const text = parts.join('\n');
  const boxes = new Uint16Array(text.length * 4).fill(NO_BOX);
  for (const [index, page] of layout.pages.entries()) {
    const start = pages[index].start;
    for (let i = 0; i < page.boxes.length; i += 1) {
      const box = page.boxes[i];
      if (!box) continue;
      const at = (start + i) * 4;
      for (let corner = 0; corner < 4; corner += 1) {
        boxes[at + corner] = Math.round(Math.min(1, Math.max(0, box[corner])) * BOX_GRID);
      }
    }
  }
  return { text, pages, boxes };
}

/** The stored form of a layout's boxes. */
export function boxesToBytes(boxes) {
  return Buffer.from(boxes.buffer, boxes.byteOffset, boxes.byteLength);
}

/** The boxes again from their stored form. */
export function boxesFromBytes(bytes) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Uint16Array(copy.buffer);
}

/** The box of the character at an offset, as fractions; null when it has none. */
export function boxAt(boxes, offset) {
  const at = offset * 4;
  if (at < 0 || at + 3 >= boxes.length || boxes[at] === NO_BOX) return null;
  return [boxes[at], boxes[at + 1], boxes[at + 2], boxes[at + 3]].map(value => value / BOX_GRID);
}

/** The page (from 0) an offset of the joined text is on. */
export function pageIndexAt(pages, offset) {
  let low = 0;
  let high = pages.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (pages[mid].start <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * The boxes of the characters from `start` to `end`, by page: each character
 * (`chars`) and the characters of a line joined into one box (`rects`).
 *
 * @param {{pages: Array<Object>, boxes: Uint16Array}} doc
 * @param {number} start
 * @param {number} end
 * @returns {Map<number, {chars: number[][], rects: number[][]}>} By page index from 0
 */
export function boxesOfRange(doc, start, end) {
  const byPage = new Map();
  for (let offset = start; offset < end; offset += 1) {
    const box = boxAt(doc.boxes, offset);
    if (!box) continue;
    const page = pageIndexAt(doc.pages, offset);
    if (!byPage.has(page)) byPage.set(page, { chars: [], rects: [] });
    const entry = byPage.get(page);
    entry.chars.push(box);
    const last = entry.rects.at(-1);
    if (last && sameLine(last, box)) {
      last[0] = Math.min(last[0], box[0]);
      last[1] = Math.min(last[1], box[1]);
      last[2] = Math.max(last[2], box[2]);
      last[3] = Math.max(last[3], box[3]);
    } else {
      entry.rects.push([...box]);
    }
  }
  return byPage;
}

/**
 * The boxes of the characters from `start` to `end` that are not spaces, by
 * page, and how many such characters have no box at all. A character without
 * a box cannot be painted over, so the check of the result counts it.
 *
 * @returns {{byPage: Map<number, number[][]>, missing: number}}
 */
export function inkOfRange(doc, text, start, end) {
  const byPage = new Map();
  let missing = 0;
  for (let offset = start; offset < end; offset += 1) {
    if (/\s/u.test(text[offset] ?? ' ')) continue;
    const box = boxAt(doc.boxes, offset);
    if (!box) {
      missing += 1;
      continue;
    }
    const page = pageIndexAt(doc.pages, offset);
    if (!byPage.has(page)) byPage.set(page, []);
    byPage.get(page).push(box);
  }
  return { byPage, missing };
}

/** Whether a character continues a line box: it overlaps it in height and is near it. */
function sameLine(rect, box) {
  const overlap = Math.min(rect[3], box[3]) - Math.max(rect[1], box[1]);
  const height = Math.min(rect[3] - rect[1], box[3] - box[1]);
  if (height <= 0 || overlap < height * 0.5) {
    // Turned text: the line runs downwards, so compare the widths instead.
    const across = Math.min(rect[2], box[2]) - Math.max(rect[0], box[0]);
    const width = Math.min(rect[2] - rect[0], box[2] - box[0]);
    return width > 0 && across >= width * 0.5 && box[1] <= rect[3] + width * 2;
  }
  return box[0] <= rect[2] + height * 2 && box[2] >= rect[0] - height * 2;
}

/**
 * The PDF of the drawn pages: one picture per page, at the page's size, and
 * the label of each finding written over its box when the output is labels.
 *
 * @param {Array<{width: number, height: number, pageWidth: number, pageHeight: number,
 *   pixels: Uint8Array, labels?: Array<{text: string, box: number[]}>}>} drawn
 *   `pixels`: deflated rows, as `drawRedactedPage` gives them (grey when `gray`)
 * @returns {Promise<Buffer>}
 */
export async function buildRedactedPdf(drawn) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setProducer('iHub Apps');
  doc.setCreator('iHub Apps');
  const font = drawn.some(page => page.labels?.length)
    ? await doc.embedFont(StandardFonts.Helvetica)
    : null;
  for (const page of drawn) {
    const image = PDFRawStream.of(
      doc.context.obj({
        Type: 'XObject',
        Subtype: 'Image',
        Width: page.width,
        Height: page.height,
        ColorSpace: page.gray ? 'DeviceGray' : 'DeviceRGB',
        BitsPerComponent: 8,
        Filter: 'FlateDecode',
        Length: PDFNumber.of(page.pixels.byteLength)
      }),
      page.pixels instanceof Uint8Array ? page.pixels : new Uint8Array(page.pixels)
    );
    const ref = doc.context.register(image);
    const target = doc.addPage([page.pageWidth, page.pageHeight]);
    const name = target.node.newXObject('Page', ref);
    target.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(page.pageWidth, 0, 0, page.pageHeight, 0, 0),
      drawObject(name instanceof PDFName ? name : PDFName.of(String(name))),
      popGraphicsState()
    );
    for (const label of page.labels || []) writeLabel(target, font, label, page);
  }
  return Buffer.from(await doc.save({ useObjectStreams: true }));
}

/** A label in white inside its black box, as large as fits. */
function writeLabel(target, font, { text, box }, page) {
  const x = box[0] * page.pageWidth;
  const width = (box[2] - box[0]) * page.pageWidth;
  const height = (box[3] - box[1]) * page.pageHeight;
  const y = page.pageHeight - box[3] * page.pageHeight;
  if (width <= 0 || height <= 0) return;
  const byHeight = height * 0.8;
  const byWidth = (width * 0.95 * 1000) / Math.max(1, font.widthOfTextAtSize(text, 1000));
  const size = Math.max(2, Math.min(byHeight, byWidth, 14));
  const textWidth = font.widthOfTextAtSize(text, size);
  target.drawText(text, {
    x: x + Math.max(0, (width - textWidth) / 2),
    y: y + Math.max(0, (height - size * 0.72) / 2),
    size,
    font,
    color: rgb(1, 1, 1)
  });
}
