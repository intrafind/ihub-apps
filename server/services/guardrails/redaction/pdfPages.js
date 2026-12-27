// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PDF pages in the redaction app (#4436), read and drawn with pdfium.
 *
 * Runs in a thread of the extraction pool (`extractionWorker.js`), or in the
 * process when the pool is off. Nothing here reaches out or stores anything:
 * it gets the bytes and answers with plain data.
 *
 * - `readPdfLayout`: the text of each page, with a box per character.
 * - `drawRedactedPage`: one page as pixels with black boxes burned in, and
 *   the check that every character that must be hidden is black.
 * - `renderPreviewPage`: one page as a PNG for the review.
 *
 * Form fields and other annotations are flattened into the page first, so a
 * value typed into a form is read, shown and redacted like printed text.
 *
 * Boxes are fractions of the page as it is shown (rotation applied):
 * `[x0, y0, x1, y1]`, origin top left, each from 0 to 1. The review and the
 * renderer scale them to their own pixel size.
 *
 * @module services/guardrails/redaction/pdfPages
 */
import { deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';

/** pdfium's error for a password-protected file (`FPDF_ERR_PASSWORD`). */
const ERR_PASSWORD = 4;
/** `FPDF_ANNOT | FPDF_PRINTING`: annotations drawn, as printed. */
const RENDER_FLAGS = 0x01 | 0x800;
/** `FLAT_PRINT`: annotations as they would be printed. */
const FLAT_PRINT = 1;
/** The grid the boxes are measured on (device units per point). */
const GRID = 100;

/** A PDF pdfium cannot open; `code` tells the caller what to say. */
export class PdfPagesError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PdfPagesError';
    this.code = code;
  }
}

let libraryPromise = null;

async function pdfium() {
  libraryPromise ??= import('@hyzyla/pdfium').then(({ PDFiumLibrary }) => PDFiumLibrary.init());
  const library = await libraryPromise;
  return library.module;
}

/** Copy bytes into pdfium's memory; the caller frees the pointer. */
function toWasm(m, bytes) {
  const pointer = m._malloc(bytes.byteLength);
  m.HEAPU8.set(bytes, pointer);
  return pointer;
}

/**
 * Open a document, run `work`, close it again.
 *
 * @template T
 * @param {Uint8Array} bytes
 * @param {(m: Object, doc: number) => T} work
 * @returns {Promise<T>}
 */
async function withDocument(bytes, work) {
  const m = await pdfium();
  const data = toWasm(m, bytes);
  const doc = m._FPDF_LoadMemDocument(data, bytes.byteLength, 0);
  if (!doc) {
    m._free(data);
    const error = m._FPDF_GetLastError();
    if (error === ERR_PASSWORD) {
      throw new PdfPagesError('encrypted', 'The PDF is protected with a password');
    }
    throw new PdfPagesError('unreadable', 'The PDF could not be read');
  }
  try {
    return work(m, doc);
  } finally {
    m._FPDF_CloseDocument(doc);
    m._free(data);
  }
}

/**
 * A page with its annotations flattened into its content, so form values are
 * text and pixels like the rest. The caller closes it.
 */
function openFlatPage(m, doc, index) {
  let page = m._FPDF_LoadPage(doc, index);
  if (!page) throw new PdfPagesError('unreadable', 'A page of the PDF could not be read');
  // 1: flattened, so the page must be loaded again to see the new content.
  if (m._FPDFPage_Flatten(page, FLAT_PRINT) === 1) {
    m._FPDF_ClosePage(page);
    page = m._FPDF_LoadPage(doc, index);
    if (!page) throw new PdfPagesError('unreadable', 'A page of the PDF could not be read');
  }
  return page;
}

/** The page's size as shown, in points (rotation applied). */
function sizeOf(m, page) {
  return { width: m._FPDF_GetPageWidthF(page), height: m._FPDF_GetPageHeightF(page) };
}

/**
 * A function that maps a point of the page (PDF user space) to fractions of
 * the page as shown.
 */
function projector(m, page, size) {
  const sizeX = Math.max(1, Math.round(size.width * GRID));
  const sizeY = Math.max(1, Math.round(size.height * GRID));
  const out = m._malloc(8);
  return {
    point(x, y) {
      m._FPDF_PageToDevice(page, 0, 0, sizeX, sizeY, 0, x, y, out, out + 4);
      const ints = m.HEAP32.subarray(out >> 2, (out >> 2) + 2);
      return [ints[0] / sizeX, ints[1] / sizeY];
    },
    free() {
      m._free(out);
    }
  };
}

/** The box of corners given in page space, as fractions of the shown page. */
function boxOf(project, left, top, right, bottom) {
  const corners = [
    project.point(left, top),
    project.point(right, top),
    project.point(left, bottom),
    project.point(right, bottom)
  ];
  const xs = corners.map(corner => corner[0]);
  const ys = corners.map(corner => corner[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(
    value => Math.round(Math.min(1, Math.max(0, value)) * 1e6) / 1e6
  );
}

/**
 * What an upload is, quickly: its page count and whether it opens at all.
 *
 * @param {Uint8Array} bytes
 * @returns {Promise<{pageCount: number}>}
 * @throws {PdfPagesError} `encrypted` or `unreadable`
 */
export async function readPdfInfo(bytes) {
  return withDocument(bytes, (m, doc) => ({ pageCount: m._FPDF_GetPageCount(doc) }));
}

/**
 * Read the text of a PDF with a box for every character.
 *
 * `text` of a page is in JavaScript string units; `boxes[i]` is the box of
 * `text[i]` (both halves of a surrogate pair get the same box), or null for
 * a character pdfium added between words and lines. Lines end with `\n`.
 *
 * @param {Uint8Array} bytes
 * @param {{maxPages?: number}} [options]
 * @returns {Promise<{pageCount: number, signatures: number,
 *   pages: Array<{width: number, height: number, text: string, boxes: Array<number[]|null>}>}>}
 * @throws {PdfPagesError} `encrypted`, `unreadable` or `tooManyPages`
 */
export async function readPdfLayout(bytes, { maxPages = Infinity } = {}) {
  return withDocument(bytes, (m, doc) => {
    const pageCount = m._FPDF_GetPageCount(doc);
    if (pageCount > maxPages) {
      throw new PdfPagesError('tooManyPages', 'The PDF has too many pages');
    }
    const signatures = Math.max(0, m._FPDF_GetSignatureCount(doc));
    const rect = m._malloc(16);
    const pages = [];
    try {
      for (let index = 0; index < pageCount; index += 1) {
        pages.push(readPage(m, doc, index, rect));
      }
    } finally {
      m._free(rect);
    }
    return { pageCount, signatures, pages };
  });
}

function readPage(m, doc, index, rect) {
  const page = openFlatPage(m, doc, index);
  const size = sizeOf(m, page);
  const textPage = m._FPDFText_LoadPage(page);
  const project = projector(m, page, size);
  const imageShare = Math.round(imageShareOf(m, page, size) * 1000) / 1000;
  let text = '';
  const boxes = [];
  try {
    const count = textPage ? m._FPDFText_CountChars(textPage) : 0;
    for (let i = 0; i < count; i += 1) {
      const code = m._FPDFText_GetUnicode(textPage, i);
      if (!code) continue;
      let char = String.fromCodePoint(code);
      const generated = m._FPDFText_IsGenerated(textPage, i) === 1;
      // pdfium marks a line end with "\r\n"; the review splits on "\n".
      if (char === '\r') continue;
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(char)) char = ' ';
      let box = null;
      if (!generated && m._FPDFText_GetLooseCharBox(textPage, i, rect)) {
        const floats = m.HEAPF32.subarray(rect >> 2, (rect >> 2) + 4);
        const [left, top, right, bottom] = floats;
        if (right > left && top > bottom) box = boxOf(project, left, top, right, bottom);
      }
      text += char;
      // One box per UTF-16 unit, so a surrogate pair has its box twice.
      boxes.push(...new Array(char.length).fill(box));
    }
  } finally {
    project.free();
    if (textPage) m._FPDFText_ClosePage(textPage);
    m._FPDF_ClosePage(page);
  }
  return { width: size.width, height: size.height, text, boxes, imageShare };
}

/** pdfium's type of an image object on a page. */
const FPDF_PAGEOBJ_IMAGE = 3;

/**
 * How much of a page its pictures cover, from 0 to 1: the area of every
 * image object's bounds, added up. A scan has one picture over the whole
 * page, even when a scanner or a filing system stamped a few words of text
 * on it.
 */
function imageShareOf(m, page, size) {
  const area = size.width * size.height;
  if (!(area > 0) || !m._FPDFPage_CountObjects) return 0;
  const bounds = m._malloc(16);
  let covered = 0;
  try {
    const count = m._FPDFPage_CountObjects(page);
    for (let i = 0; i < count; i += 1) {
      const object = m._FPDFPage_GetObject(page, i);
      if (!object || m._FPDFPageObj_GetType(object) !== FPDF_PAGEOBJ_IMAGE) continue;
      if (!m._FPDFPageObj_GetBounds(object, bounds, bounds + 4, bounds + 8, bounds + 12)) continue;
      const [left, bottom, right, top] = m.HEAPF32.subarray(bounds >> 2, (bounds >> 2) + 4);
      covered += Math.max(0, right - left) * Math.max(0, top - bottom);
    }
  } finally {
    m._free(bounds);
  }
  return Math.min(1, covered / area);
}

/**
 * Draw a page into a pdfium bitmap at a pixel size, run `work` on its BGRA
 * pixels, free it.
 */
function withBitmap(m, doc, index, scaleOf, work) {
  const page = openFlatPage(m, doc, index);
  try {
    const size = sizeOf(m, page);
    const { width, height } = scaleOf(size);
    const bitmap = m._FPDFBitmap_Create(width, height, 0);
    if (!bitmap) throw new PdfPagesError('unreadable', 'The page is too large to draw');
    try {
      m._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
      m._FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, RENDER_FLAGS);
      const stride = m._FPDFBitmap_GetStride(bitmap);
      const pointer = m._FPDFBitmap_GetBuffer(bitmap);
      return work({ m, bitmap, width, height, stride, pointer, size });
    } finally {
      m._FPDFBitmap_Destroy(bitmap);
    }
  } finally {
    m._FPDF_ClosePage(page);
  }
}

/** A fraction box in whole pixels, grown by `pad` and kept on the page. */
function pixelBox(box, width, height, pad = 0) {
  const x0 = Math.max(0, Math.floor(box[0] * width) - pad);
  const y0 = Math.max(0, Math.floor(box[1] * height) - pad);
  const x1 = Math.min(width, Math.ceil(box[2] * width) + pad);
  const y1 = Math.min(height, Math.ceil(box[3] * height) + pad);
  return { x0, y0, x1, y1 };
}

/**
 * Pixels from pdfium's BGRx rows to tight rows: grey (one byte a pixel) when
 * no pixel has a colour, which is a third of the size, else RGB.
 */
function pixelsOf(drawn) {
  const { m, width, height, stride, pointer } = drawn;
  const source = m.HEAPU8.subarray(pointer, pointer + stride * height);
  for (let y = 0; y < height; y += 1) {
    let from = y * stride;
    for (let x = 0; x < width; x += 1) {
      if (source[from] !== source[from + 1] || source[from + 1] !== source[from + 2]) {
        return { gray: false, raw: rgbOf(drawn) };
      }
      from += 4;
    }
  }
  const gray = Buffer.alloc(width * height);
  for (let y = 0; y < height; y += 1) {
    let from = y * stride;
    let to = y * width;
    for (let x = 0; x < width; x += 1) {
      gray[to] = source[from];
      from += 4;
      to += 1;
    }
  }
  return { gray: true, raw: gray };
}

/** Pixels from pdfium's BGRx rows to tight RGB rows. */
function rgbOf({ m, width, height, stride, pointer }) {
  const source = m.HEAPU8.subarray(pointer, pointer + stride * height);
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    let from = y * stride;
    let to = y * width * 3;
    for (let x = 0; x < width; x += 1) {
      rgb[to] = source[from + 2];
      rgb[to + 1] = source[from + 1];
      rgb[to + 2] = source[from];
      from += 4;
      to += 3;
    }
  }
  return rgb;
}

/** A pixel lighter than this in every channel counts as paper, not ink. */
const PAPER = 0xf0;

/**
 * Draw one page with black boxes burned in.
 *
 * `cover` are the boxes to paint black (findings, grown a little); `hidden`
 * are the boxes of every character that must not be seen; `inked` are the
 * boxes of the hidden characters that are not spaces.
 *
 * Two checks, and the caller fails the job when either counts anything:
 * - Before painting, each `inked` box must hold some ink of the page as
 *   drawn. A box over blank paper is not where its character is drawn, so
 *   the character would stay visible somewhere else (`blank`).
 * - After painting, each pixel of each `hidden` box must be black
 *   (`uncovered`).
 *
 * @param {Uint8Array} bytes
 * @param {{page: number, dpi: number, cover: number[][], hidden: number[][],
 *   inked?: number[][], pad?: number}} request - `page` from 0
 * @returns {Promise<{width: number, height: number, pageWidth: number, pageHeight: number,
 *   pixels: Uint8Array, gray: boolean, uncovered: number, blank: number}>}
 *   `pixels`: the rows, deflated; grey when `gray`, else RGB
 */
export async function drawRedactedPage(bytes, { page, dpi, cover, hidden, inked = [], pad = 2 }) {
  return withDocument(bytes, (m, doc) =>
    withBitmap(
      m,
      doc,
      page,
      size => ({
        width: Math.max(1, Math.round((size.width / 72) * dpi)),
        height: Math.max(1, Math.round((size.height / 72) * dpi))
      }),
      drawn => {
        const { width, height, bitmap, stride, pointer, size } = drawn;
        const pixels = m.HEAPU8.subarray(pointer, pointer + stride * height);
        let blank = 0;
        for (const box of inked) {
          const { x0, y0, x1, y1 } = pixelBox(box, width, height);
          let ink = false;
          for (let y = y0; y < y1 && !ink; y += 1) {
            for (let x = x0; x < x1; x += 1) {
              const at = y * stride + x * 4;
              if (pixels[at] < PAPER || pixels[at + 1] < PAPER || pixels[at + 2] < PAPER) {
                ink = true;
                break;
              }
            }
          }
          if (!ink) blank += 1;
        }
        for (const box of cover) {
          const { x0, y0, x1, y1 } = pixelBox(box, width, height, pad);
          if (x1 > x0 && y1 > y0) {
            m._FPDFBitmap_FillRect(bitmap, x0, y0, x1 - x0, y1 - y0, 0xff000000);
          }
        }
        let uncovered = 0;
        for (const box of hidden) {
          const { x0, y0, x1, y1 } = pixelBox(box, width, height);
          let black = true;
          for (let y = y0; y < y1 && black; y += 1) {
            for (let x = x0; x < x1; x += 1) {
              const at = y * stride + x * 4;
              if (pixels[at] | pixels[at + 1] | pixels[at + 2]) {
                black = false;
                break;
              }
            }
          }
          if (!black) uncovered += 1;
        }
        const { gray, raw } = pixelsOf(drawn);
        return {
          width,
          height,
          pageWidth: size.width,
          pageHeight: size.height,
          pixels: deflateSync(raw),
          gray,
          uncovered,
          blank
        };
      }
    )
  );
}

/**
 * One page as a PNG for the review, `width` pixels wide.
 *
 * @param {Uint8Array} bytes
 * @param {{page: number, width: number}} request - `page` from 0
 * @returns {Promise<{png: Buffer, width: number, height: number}>}
 */
export async function renderPreviewPage(bytes, { page, width: wanted }) {
  return withDocument(bytes, (m, doc) => {
    if (page < 0 || page >= m._FPDF_GetPageCount(doc)) {
      throw new PdfPagesError('noSuchPage', 'The PDF has no such page');
    }
    return withBitmap(
      m,
      doc,
      page,
      size => ({
        width: wanted,
        height: Math.max(1, Math.round((size.height / size.width) * wanted))
      }),
      drawn => {
        const rgb = rgbOf(drawn);
        const png = new PNG({ width: drawn.width, height: drawn.height });
        for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
          png.data[j] = rgb[i];
          png.data[j + 1] = rgb[i + 1];
          png.data[j + 2] = rgb[i + 2];
          png.data[j + 3] = 255;
        }
        return { png: PNG.sync.write(png), width: drawn.width, height: drawn.height };
      }
    );
  });
}

/** The calls the extraction pool runs for the redaction app, by name. */
export const PDF_CALLS = Object.freeze({
  info: bytes => readPdfInfo(bytes),
  layout: (bytes, request) => readPdfLayout(bytes, request),
  draw: (bytes, request) => drawRedactedPage(bytes, request),
  preview: (bytes, request) => renderPreviewPage(bytes, request),
  // Text recognition of a scanned page (slice 5): loaded only when a scan comes.
  ocr: async (bytes, request) => (await import('./ocrPages.js')).recognisePdfPage(bytes, request)
});
