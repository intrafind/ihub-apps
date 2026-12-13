// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { renderPagePreview, renderPageSheet, renderPagesForRecognition } from './PdfService.js';

/**
 * Render up to `maxPages` pages of a scanned PDF as base64 PNG images with
 * pdfium (`renderPagePreview`). The work is CPU-bound WASM: callers on the
 * server go through `services/projects/extractionPool.js`, which runs this in
 * a worker thread; the thread and the thread-less fallback both land here.
 *
 * @param {Buffer|Uint8Array} bytes - PDF bytes.
 * @param {number} maxPages
 * @returns {Promise<{pageImages: string[], pages: number}>}
 */
export async function renderScannedPdfPagesInProcess(bytes, maxPages) {
  const first = await renderPagePreview(bytes, 1);
  const totalPages = first.pages || 1;
  const pageImages = [first.png.toString('base64')];
  const limit = Math.min(totalPages, maxPages);
  for (let p = 2; p <= limit; p += 1) {
    const rendered = await renderPagePreview(bytes, p);
    pageImages.push(rendered.png.toString('base64'));
  }
  return { pageImages, pages: totalPages };
}

/**
 * Render chosen pages of a PDF as base64 PNGs for text recognition
 * (`services/ocr/textRecognition.js`). CPU-bound WASM like the above: callers
 * go through `renderPdfPagesForRecognition` of the extraction pool.
 *
 * @param {Buffer|Uint8Array} bytes - PDF bytes.
 * @param {number[]} pageNumbers - 1-based; numbers past the end are skipped.
 * @returns {Promise<{images: Array<{page: number, base64: string}>, pages: number}>}
 */
export async function renderPdfPagesForRecognitionInProcess(bytes, pageNumbers) {
  return renderPagesForRecognition(bytes, pageNumbers);
}

/**
 * Render chosen pages of a PDF into one page sheet (`renderPageSheet`), for
 * the model to see how an uploaded document is designed. CPU-bound WASM like
 * the above: callers go through `renderPdfPageSheet` of the extraction pool.
 *
 * @param {Buffer|Uint8Array} bytes - PDF bytes.
 * @param {number[]} pageNumbers - 1-based.
 * @returns {Promise<{base64: string|null, width: number, height: number, pages: number, rendered: number[]}>}
 */
export async function renderPdfPageSheetInProcess(bytes, pageNumbers) {
  const { png, width, height, pages, rendered } = await renderPageSheet(bytes, pageNumbers);
  return { base64: png ? png.toString('base64') : null, width, height, pages, rendered };
}
