// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Pictures of pages for the repair: the part a figure covers, for a model to
 * describe, and whether a page looks as it did before.
 *
 * @module services/documents/accessibility/service/pagePictures
 */
import { PNG } from 'pngjs';
import { usePdfium } from '../engine/readDocument.js';

/** Longest side of the picture of a figure, in pixels. */
const LONGEST_SIDE = 1200;
/** Of a page that is drawn to cut a figure out of it. */
const LONGEST_PAGE_SIDE = 4000;
/** Of a page that is compared. A page may be 200 inches wide; most are drawn as they are. */
const LONGEST_COMPARED_SIDE = 2000;
const MARGIN = 4;
/** Words around a figure that go with it. */
const NEAR_LENGTH = 800;

/** A channel that differs by less is the soft edge of a letter, not another drawing. */
const VISIBLE = 128;
/** Pixels of a page that may differ: thin edges of letters whose font program was replaced. */
const DIFFERENT_SHARE = 0.0001;

async function withDocument(bytes, work) {
  const library = await usePdfium();
  const document = await library.loadDocument(new Uint8Array(bytes));
  try {
    return await work(document, library.module);
  } finally {
    document.destroy();
  }
}

/** @returns {Promise<number|null>} Null for a file pdfium does not open. */
export const pageCountOf = bytes =>
  withDocument(bytes, document => document.getPageCount()).catch(() => null);

/** A box of the page as pixels of its picture; the program knows about rotation and margins. */
function pixelsOf(module, page, { width, height }, [left, bottom, right, top]) {
  const at = module.wasmExports.malloc(8);
  try {
    const corner = (x, y) => {
      module._FPDF_PageToDevice(page.pageIdx, 0, 0, width, height, 0, x, y, at, at + 4);
      return [...new Int32Array(module.HEAPU8.buffer, at, 2)];
    };
    const [[x0, y0], [x1, y1]] = [corner(left, bottom), corner(right, top)];
    const clamp = (value, max) => Math.max(0, Math.min(max, Math.round(value)));
    return {
      x: clamp(Math.min(x0, x1) - MARGIN, width),
      y: clamp(Math.min(y0, y1) - MARGIN, height),
      right: clamp(Math.max(x0, x1) + MARGIN, width),
      bottom: clamp(Math.max(y0, y1) + MARGIN, height)
    };
  } finally {
    module.wasmExports.free(at);
  }
}

function cut(image, { x, y, right, bottom }) {
  const png = new PNG({ width: right - x, height: bottom - y });
  const source = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  for (let row = y; row < bottom; row += 1) {
    source.copy(
      png.data,
      (row - y) * png.width * 4,
      (row * image.width + x) * 4,
      (row * image.width + right) * 4
    );
  }
  return PNG.sync.write(png);
}

const pageOf = node => node.content?.[0]?.page ?? pageOfChildren(node);
function pageOfChildren(node) {
  for (const child of node.children || []) {
    const page = pageOf(child);
    if (page !== undefined) return page;
  }
  return undefined;
}

/** The texts of the plan with their places. */
function textsOf(nodes, found = []) {
  for (const node of nodes) {
    if (node.text && node.box) found.push({ text: node.text, box: node.box, page: pageOf(node) });
    else if (node.children) textsOf(node.children, found);
  }
  return found;
}

/** The words closest to a figure on its page, in reading order. */
function wordsNear(figure, page, texts) {
  const [left, bottom, right, top] = figure.box;
  const distance = ({ box }) =>
    Math.max(0, box[1] - top, bottom - box[3]) + Math.max(0, box[0] - right, left - box[2]);
  const chosen = new Set();
  let length = 0;
  for (const entry of texts
    .filter(candidate => candidate.page === page)
    .sort((a, b) => distance(a) - distance(b))) {
    if (length >= NEAR_LENGTH) break;
    chosen.add(entry);
    length += entry.text.length;
  }
  return texts
    .filter(entry => chosen.has(entry))
    .map(({ text }) => text)
    .join('\n')
    .slice(0, NEAR_LENGTH * 2);
}

/**
 * The pictures of figures, each with the words around it.
 *
 * @param {Uint8Array} bytes
 * @param {Object[]} figures - Nodes of the plan.
 * @param {Object} plan
 * @returns {Promise<Array<{ id: number, page: number, png: Uint8Array, near: string }>>}
 */
export function picturesOf(bytes, figures, plan) {
  const texts = textsOf(plan.children);
  return withDocument(bytes, async (document, module) => {
    const pictures = [];
    for (const figure of figures) {
      const index = pageOf(figure);
      if (index === undefined || !figure.box) continue;
      const page = document.getPage(index);
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const [left, bottom, right, top] = figure.box;
      const scale = Math.min(
        3,
        LONGEST_SIDE / Math.max(right - left, top - bottom, 1),
        LONGEST_PAGE_SIDE / Math.max(originalWidth, originalHeight, 1)
      );
      const image = await page.render({ scale, render: 'bitmap' });
      const area = pixelsOf(module, page, image, figure.box);
      if (area.right - area.x < 1 || area.bottom - area.y < 1) continue;
      pictures.push({
        id: figure.id,
        page: index + 1,
        png: cut(image, area),
        near: wordsNear(figure, index, texts)
      });
    }
    return pictures;
  });
}

function isSame(before, after) {
  if (before.width !== after.width || before.height !== after.height) return false;
  const allowed = Math.max(8, before.width * before.height * DIFFERENT_SHARE);
  let different = 0;
  for (let at = 0; at < before.data.length; at += 4) {
    if (
      Math.abs(before.data[at] - after.data[at]) > VISIBLE ||
      Math.abs(before.data[at + 1] - after.data[at + 1]) > VISIBLE ||
      Math.abs(before.data[at + 2] - after.data[at + 2]) > VISIBLE
    ) {
      different += 1;
      if (different > allowed) return false;
    }
  }
  return true;
}

function pictureToCompare(page) {
  const { originalWidth, originalHeight } = page.getOriginalSize();
  const scale = Math.min(1, LONGEST_COMPARED_SIDE / Math.max(originalWidth, originalHeight, 1));
  return page.render({ scale, render: 'bitmap' });
}

/** The numbers of the pages, from 1, that do not look the same in both files. */
export function changedPages(before, after) {
  return withDocument(before, one =>
    withDocument(after, async other => {
      const changed = [];
      for (let index = 0; index < one.getPageCount(); index += 1) {
        if (
          index >= other.getPageCount() ||
          !isSame(
            await pictureToCompare(one.getPage(index)),
            await pictureToCompare(other.getPage(index))
          )
        ) {
          changed.push(index + 1);
        }
      }
      return changed;
    })
  );
}
