// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { PNG } from 'pngjs';
import logger from '../../../utils/logger.js';
import { DEFAULT_TIMEOUT_MS, DocumentGenerationError, renderInWorker } from '../renderService.js';

/**
 * Server-side PDF generation.
 *
 * `createPdf` builds and renders a document spec (see `buildDocument.js`) in
 * a worker thread (`../renderService.js`): layout is CPU-bound and the input
 * may come from a model. `renderPagePreview` rasterises one page with pdfium
 * (WASM), so a model can look at what it produced.
 */

const COMPONENT = 'PdfService';

export { DEFAULT_TIMEOUT_MS };

/**
 * Build and render a document spec.
 *
 * @param {import('./buildDocument.js').PdfSpec} spec - Plain JSON.
 * @param {Object} [options]
 * @param {number} [options.timeoutMs]
 * @param {Object} [options.assets] - Template files (fonts, letterhead), see
 *   `../templates/applyTemplate.js`.
 * @returns {Promise<{ buffer: Buffer, pages: number, warnings: string[] }>}
 */
export async function createPdf(spec, { timeoutMs = DEFAULT_TIMEOUT_MS, assets } = {}) {
  if (!spec || typeof spec !== 'object') {
    throw new DocumentGenerationError('A document spec is required.', 'invalid');
  }
  const started = Date.now();
  try {
    const { buffer, meta, warnings } = await renderInWorker('pdf', { spec, assets }, { timeoutMs });
    logger.info('PDF generated', {
      component: COMPONENT,
      pages: meta.pages,
      bytes: buffer.length,
      durationMs: Date.now() - started,
      warnings: warnings.length
    });
    return { buffer, pages: meta.pages, warnings };
  } catch (error) {
    logger.warn('PDF generation failed', {
      component: COMPONENT,
      code: error.code,
      error: error.message,
      durationMs: Date.now() - started
    });
    throw error;
  }
}

let pdfiumLibrary = null;

async function getPdfium() {
  if (!pdfiumLibrary) {
    const { PDFiumLibrary } = await import('@hyzyla/pdfium');
    pdfiumLibrary = await PDFiumLibrary.init();
  }
  return pdfiumLibrary;
}

/** Longest edge of one page on a page sheet, in pixels. */
const SHEET_PAGE_EDGE = 900;
/** Most pages on one page sheet. */
export const SHEET_MAX_PAGES = 4;
const SHEET_GAP = 16;
const SHEET_BACKGROUND = [0xee, 0xee, 0xee];
const SHEET_FRAME = [0xbb, 0xbb, 0xbb];

/**
 * Render chosen pages of a PDF side by side into one PNG, two pages a row,
 * left to right and top to bottom: a "page sheet" a model can look at to see
 * how the pages are designed. One image, because a tool result carries one.
 * Each page has a thin frame, so white pages stand out from the background.
 * Page numbers past the end are skipped.
 *
 * @param {Buffer|Uint8Array} buffer - PDF bytes.
 * @param {number[]} pageNumbers - 1-based; at most {@link SHEET_MAX_PAGES} are rendered.
 * @returns {Promise<{ png: Buffer, width: number, height: number, pages: number, rendered: number[] }>}
 *   `pages`: how many pages the PDF has; `rendered`: the pages on the sheet, in order.
 */
export async function renderPageSheet(buffer, pageNumbers) {
  const library = await getPdfium();
  const document = await library.loadDocument(new Uint8Array(buffer));
  try {
    const pages = document.getPageCount();
    const bitmaps = [];
    for (const pageNumber of pageNumbers) {
      if (bitmaps.length >= SHEET_MAX_PAGES) break;
      const number = Math.floor(pageNumber);
      if (!(number >= 1 && number <= pages)) continue;
      const page = document.getPage(number - 1);
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const scale = Math.min(2, SHEET_PAGE_EDGE / Math.max(originalWidth, originalHeight, 1));
      const image = await page.render({ scale, render: 'bitmap' });
      bitmaps.push({ number, width: image.width, height: image.height, data: image.data });
    }
    if (!bitmaps.length) return { png: null, width: 0, height: 0, pages, rendered: [] };
    const columns = bitmaps.length === 1 ? 1 : 2;
    const rows = Math.ceil(bitmaps.length / columns);
    const cellWidth = Math.max(...bitmaps.map(b => b.width)) + 2;
    const cellHeight = Math.max(...bitmaps.map(b => b.height)) + 2;
    const width = columns * cellWidth + (columns + 1) * SHEET_GAP;
    const height = rows * cellHeight + (rows + 1) * SHEET_GAP;
    const sheet = new PNG({ width, height });
    const fill = (x, y, w, h, [r, g, b]) => {
      for (let row = y; row < y + h; row += 1) {
        for (let col = x; col < x + w; col += 1) {
          const at = (row * width + col) * 4;
          sheet.data[at] = r;
          sheet.data[at + 1] = g;
          sheet.data[at + 2] = b;
          sheet.data[at + 3] = 255;
        }
      }
    };
    fill(0, 0, width, height, SHEET_BACKGROUND);
    bitmaps.forEach((bitmap, index) => {
      const x = SHEET_GAP + (index % columns) * (cellWidth + SHEET_GAP);
      const y = SHEET_GAP + Math.floor(index / columns) * (cellHeight + SHEET_GAP);
      fill(x, y, bitmap.width + 2, bitmap.height + 2, SHEET_FRAME);
      const source = Buffer.from(bitmap.data);
      for (let row = 0; row < bitmap.height; row += 1) {
        const from = row * bitmap.width * 4;
        source.copy(sheet.data, ((y + 1 + row) * width + x + 1) * 4, from, from + bitmap.width * 4);
      }
    });
    return {
      png: PNG.sync.write(sheet),
      width,
      height,
      pages,
      rendered: bitmaps.map(b => b.number)
    };
  } finally {
    document.destroy();
  }
}

/** Longest edge of a page rendered for text recognition, in pixels. */
const RECOGNITION_MAX_EDGE = 2400;

/**
 * Render chosen pages of a PDF to PNG for text recognition: scale 2 (about
 * 1190 px wide for A4), the longest edge capped so an oversized page cannot
 * take the memory of the process. The document is loaded once for all of them.
 * Page numbers past the end are skipped.
 *
 * @param {Buffer|Uint8Array} buffer - PDF bytes.
 * @param {number[]} pageNumbers - 1-based.
 * @returns {Promise<{ images: Array<{ page: number, base64: string }>, pages: number }>}
 */
export async function renderPagesForRecognition(buffer, pageNumbers) {
  const library = await getPdfium();
  const document = await library.loadDocument(new Uint8Array(buffer));
  try {
    const pages = document.getPageCount();
    const images = [];
    for (const pageNumber of pageNumbers) {
      const number = Math.floor(pageNumber);
      if (!(number >= 1 && number <= pages)) continue;
      const page = document.getPage(number - 1);
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const scale = Math.min(2, RECOGNITION_MAX_EDGE / Math.max(originalWidth, originalHeight, 1));
      const image = await page.render({ scale, render: 'bitmap' });
      const png = new PNG({ width: image.width, height: image.height });
      png.data = Buffer.from(image.data);
      images.push({ page: number, base64: PNG.sync.write(png).toString('base64') });
    }
    return { images, pages };
  } finally {
    document.destroy();
  }
}

/** Longest edge of a preview image, in pixels. */
const PREVIEW_MAX_EDGE = 1400;

/**
 * Render one page of a PDF to PNG.
 *
 * @param {Buffer} buffer - PDF bytes.
 * @param {number} pageNumber - 1-based.
 * @returns {Promise<{ png: Buffer, width: number, height: number, pages: number }>}
 */
export async function renderPagePreview(buffer, pageNumber = 1) {
  const library = await getPdfium();
  const document = await library.loadDocument(new Uint8Array(buffer));
  try {
    const pages = document.getPageCount();
    const index = Math.min(Math.max(Math.floor(pageNumber) || 1, 1), pages) - 1;
    const page = document.getPage(index);
    const { originalWidth, originalHeight } = page.getOriginalSize();
    const scale = Math.min(2, PREVIEW_MAX_EDGE / Math.max(originalWidth, originalHeight, 1));
    const image = await page.render({ scale, render: 'bitmap' });
    const png = new PNG({ width: image.width, height: image.height });
    png.data = Buffer.from(image.data);
    return {
      png: PNG.sync.write(png),
      width: image.width,
      height: image.height,
      pages,
      page: index + 1
    };
  } finally {
    document.destroy();
  }
}
