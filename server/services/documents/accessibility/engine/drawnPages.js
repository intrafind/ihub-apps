// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Pages as pdfium draws them, for the steps that compare what a file says with what can be seen.
 * `module` is pdfium in each function, see `usePdfium`.
 *
 * @module services/documents/accessibility/engine/drawnPages
 */

const TEXT = 1;
const PATH = 2;
const PICTURE = 3;
const FORM = 5;
/** What stands before the number of an object in its key, as `readPages` counts them. */
const PREFIX = new Map([
  [TEXT, ''],
  [PATH, 'p'],
  [PICTURE, 'i']
]);
const DEEPEST = 8;
const WHITE = 0xffffffff;

/**
 * Opens a file as long as `use` runs.
 *
 * @param {(document: number) => *} use - Gets 0 for a file that pdfium cannot open.
 */
export function withDocument(module, bytes, use) {
  const at = module.wasmExports.malloc(bytes.length);
  module.HEAPU8.set(bytes, at);
  const document = module._FPDF_LoadMemDocument(at, bytes.length, 0);
  try {
    return use(document);
  } finally {
    if (document) module._FPDF_CloseDocument(document);
    module.wasmExports.free(at);
  }
}

/** Opens a page as long as `use` runs. Null for a page that cannot be opened. */
export function withPage(module, document, index, use) {
  const page = document && module._FPDF_LoadPage(document, index);
  if (!page) return null;
  try {
    return use(page);
  } finally {
    module._FPDF_ClosePage(page);
  }
}

/** Looks at pages of a file, one for each entry with a `page`. What cannot be opened gets no look. */
export function drawPages(module, bytes, wanted, look) {
  if (!wanted.length) return;
  withDocument(module, bytes, document => {
    for (const entry of wanted)
      withPage(module, document, entry.page.index, own => look(own, entry));
  });
}

/** The size of a page in points: `[width, height]`. */
export const pointsOf = (module, page) => [
  module._FPDF_GetPageWidthF(page),
  module._FPDF_GetPageHeightF(page)
];

/** The size of the picture of a page, in pixels. */
export function pixelsOf(module, page, perPoint, longestSide) {
  const sides = pointsOf(module, page);
  const scale = Math.min(perPoint, longestSide / Math.max(...sides, 1));
  const [width, height] = sides.map(side => Math.max(1, Math.ceil(side * scale)));
  return { width, height };
}

/**
 * The picture of a page, or only of a part of it: blue, green, red and a spare byte for each pixel.
 *
 * @param {{ width: number, height: number }} size - Of the whole page.
 * @param {number[]} [part] - `[left, top, right, bottom]`
 * @param {number} [flags] - Of pdfium.
 */
export function drawn(module, page, { width, height }, part = [0, 0, width, height], flags = 0) {
  const [left, top, right, bottom] = part;
  const [wide, tall] = [right - left, bottom - top];
  const bitmap = module._FPDFBitmap_Create(wide, tall, 0);
  if (!bitmap) throw new Error('No memory to draw a page');
  module._FPDFBitmap_FillRect(bitmap, 0, 0, wide, tall, WHITE);
  module._FPDF_RenderPageBitmap(bitmap, page, -left, -top, width, height, 0, flags);
  const at = module._FPDFBitmap_GetBuffer(bitmap);
  const data = module.HEAPU8.slice(at, at + wide * tall * 4);
  module._FPDFBitmap_Destroy(bitmap);
  return data;
}

/** Boxes of a page in points as whole pixels of its picture: `[left, top, right, bottom]`. */
export function cornersOn(module, page, { width, height }, boxes) {
  const at = module.wasmExports.malloc(8);
  const corner = (x, y) => {
    module._FPDF_PageToDevice(page, 0, 0, width, height, 0, x, y, at, at + 4);
    return [...new Int32Array(module.HEAPU8.buffer, at, 2)];
  };
  const places = boxes.map(([l, b, r, t]) => {
    const [one, other] = [corner(l, b), corner(r, t)];
    return [
      Math.min(one[0], other[0]),
      Math.min(one[1], other[1]),
      Math.max(one[0], other[0]),
      Math.max(one[1], other[1])
    ];
  });
  module.wasmExports.free(at);
  return places;
}

/** The texts, paths and pictures of a page by their key, as `readPages` counts them. */
export function objectsOf(module, page) {
  const found = new Map();
  const walk = (count, get, key, depth) => {
    const next = new Map();
    for (let index = 0; index < count; index += 1) {
      const object = get(index);
      const type = module._FPDFPageObj_GetType(object);
      const isOpened = type === FORM && depth < DEEPEST;
      if (!isOpened && !PREFIX.has(type)) continue;
      const at = next.get(type) || 0;
      next.set(type, at + 1);
      if (isOpened) {
        walk(
          module._FPDFFormObj_CountObjects(object),
          inner => module._FPDFFormObj_GetObject(object, inner),
          `${key}${at}/`,
          depth + 1
        );
      } else found.set(`${key}${PREFIX.get(type)}${at}`, object);
    }
  };
  walk(
    module._FPDFPage_CountObjects(page),
    index => module._FPDFPage_GetObject(page, index),
    '',
    0
  );
  return found;
}
