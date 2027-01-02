// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Opens a PDF for the repair and reads what stands on its pages.
 *
 * @module services/documents/accessibility/engine/readDocument
 */
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFStream } from 'pdf-lib';
import { readPages } from '../../../translation/engine/pdfPages.js';
import { RepairRefusal } from '../errors.js';
import { markColouredPictures } from './colouredPictures.js';
import { dropDeleted } from './deletedObjects.js';
import { markHiddenText } from './hiddenText.js';
import { partJoinedSigns } from './joinedSigns.js';
import { contentOf, dictAt, isName, joinBytes, listAt, name, textAt } from './pdfObjects.js';
import { withTracedText } from './tracedText.js';

const REMOVE_SECURITY = 3;
const PASSWORD_ERROR = 4;
const DEEPEST = 16;

let library = null;

/** pdfium with or without options for its program, for the browser. */
export async function usePdfium(options) {
  library ??= PDFiumLibrary.init(options);
  return library;
}

/**
 * The file without its protection. Many published files need no password to
 * open but forbid changes; without a password they cannot be read here.
 */
async function withoutProtection(bytes) {
  const { module } = await usePdfium();
  const at = module.wasmExports.malloc(bytes.length);
  module.HEAPU8.set(bytes, at);
  const document = module._FPDF_LoadMemDocument(at, bytes.length, 0);
  if (!document) {
    const isPassword = module._FPDF_GetLastError() === PASSWORD_ERROR;
    module.wasmExports.free(at);
    throw isPassword
      ? new RepairRefusal('password', 'The PDF opens only with a password')
      : new RepairRefusal('damaged', 'The PDF is damaged');
  }
  const parts = [];
  // FPDF_FILEWRITE: its version, then the function that takes the next part.
  const writer = module.wasmExports.malloc(8);
  const write = module.addFunction((_, data, size) => {
    parts.push(module.HEAPU8.slice(data, data + size));
    return 1;
  }, 'iiii');
  try {
    module.setValue(writer, 1, 'i32');
    module.setValue(writer + 4, write, 'i32');
    if (!module._FPDF_SaveAsCopy(document, writer, REMOVE_SECURITY)) {
      throw new RepairRefusal('damaged', 'The PDF cannot be read');
    }
  } finally {
    module.removeFunction(write);
    module.wasmExports.free(writer);
    module._FPDF_CloseDocument(document);
    module.wasmExports.free(at);
  }
  return joinBytes(parts);
}

function isSigned(doc) {
  // Rights that the maker of the file has signed, such as filling in with a plain reader.
  if (dictAt(doc.catalog, 'Perms')?.keys().length) return true;
  const seen = new Set();
  const visit = (fields, inherited, depth) =>
    (fields?.asArray() || []).some(ref => {
      const field = doc.context.lookup(ref);
      if (!(field instanceof PDFDict) || depth > DEEPEST || seen.has(field)) return false;
      seen.add(field);
      const type = field.lookup(name('FT')) || inherited;
      return (
        (isName(type, 'Sig') && field.has(name('V'))) ||
        visit(listAt(field, 'Kids'), type, depth + 1)
      );
    });
  return visit(listAt(dictAt(doc.catalog, 'AcroForm'), 'Fields'), null, 0);
}

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<{ doc: PDFDocument, bytes: Uint8Array, wasProtected: boolean }>}
 */
export async function openPdf(bytes) {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  if (!start.includes('%PDF-')) throw new RepairRefusal('not-a-pdf', 'The file is not a PDF');
  const original = bytes;
  let wasProtected = false;
  const load = async () => {
    try {
      return await PDFDocument.load(bytes, { updateMetadata: false });
    } catch (error) {
      if (/encrypted/i.test(error.message)) return null;
      throw new RepairRefusal('damaged', 'The PDF is damaged', { cause: error });
    }
  };
  let doc = await load();
  if (!doc) {
    bytes = await withoutProtection(bytes);
    wasProtected = true;
    doc = await load();
    if (!doc) throw new RepairRefusal('password', 'The protection of the PDF cannot be removed');
  }
  try {
    doc.getPages();
  } catch (error) {
    throw new RepairRefusal('damaged', 'The pages of the PDF are damaged', { cause: error });
  }
  const withoutDeleted = await dropDeleted(doc, bytes, original);
  if (withoutDeleted) {
    bytes = withoutDeleted;
    doc = await load();
  }
  if (isSigned(doc)) throw new RepairRefusal('signed', 'The PDF is signed');
  if (isDrawnByViewer(doc)) {
    throw new RepairRefusal('dynamic-form', 'The PDF is an XFA form without pages of its own');
  }
  return { doc, bytes, wasProtected };
}

/** Whether the pages are only a stand-in, and a viewer is to draw others from the form in the file. */
function isDrawnByViewer(doc) {
  if (doc.catalog.lookup(name('NeedsRendering'))?.asBoolean?.()) return true;
  const form = dictAt(doc.catalog, 'AcroForm')?.lookup(name('XFA'));
  const parts =
    form instanceof PDFArray ? form.asArray().map(part => doc.context.lookup(part)) : [form];
  const text = parts
    .filter(part => part instanceof PDFStream)
    .map(part => {
      try {
        return new TextDecoder().decode(contentOf(part));
      } catch {
        return '';
      }
    })
    .join('');
  return /<(?:\w+:)?dynamicRender\b[^>]*>\s*required\b/.test(text);
}

/** An entry of a form field, which can stand at one of its parents. */
export function inherited(field, key) {
  for (let at = field, depth = 0; at && depth < DEEPEST; at = dictAt(at, 'Parent'), depth += 1) {
    const value = at.lookup(name(key));
    if (value !== undefined) return value;
  }
  return undefined;
}

const decoded = value =>
  value instanceof PDFName
    ? value.decodeText()
    : typeof value?.decodeText === 'function'
      ? value.decodeText()
      : '';

/** The flag of an annotation that is not shown. */
export const HIDDEN = 2;

/** Where a link goes, as a text that is the same for the same target. */
function targetOf(annotation) {
  const action = dictAt(annotation, 'A');
  const target =
    action?.lookup(name('URI')) || action?.lookup(name('D')) || annotation.lookup(name('Dest'));
  return target ? target.toString() : '';
}

/** Links, form fields and comments of a page, as plain data. */
export function annotationsOf(page) {
  const { context } = page.doc;
  const list = listAt(page.node, 'Annots')?.asArray() || [];
  /** The place of another annotation of the page, or undefined. */
  const indexOf = ref => {
    const at = ref ? list.indexOf(ref) : -1;
    return at < 0 ? undefined : at;
  };
  return list.flatMap((ref, index) => {
    const annotation = context.lookup(ref);
    if (!(annotation instanceof PDFDict)) return [];
    const corners = (listAt(annotation, 'Rect')?.asArray() || []).map(
      value => context.lookup(value, PDFNumber)?.asNumber() || 0
    );
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = corners;
    const subtype = decoded(annotation.lookup(name('Subtype')));
    const isHidden = Boolean((annotation.lookup(name('F'))?.asNumber?.() || 0) & HIDDEN);
    const isWidget = subtype === 'Widget';
    return [
      {
        index,
        subtype,
        isHidden,
        box: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)],
        contents: textAt(annotation, 'Contents'),
        ...(subtype === 'Link'
          ? { uri: textAt(dictAt(annotation, 'A'), 'URI'), target: targetOf(annotation) }
          : {}),
        ...(subtype === 'Popup' ? { owner: indexOf(annotation.get(name('Parent'))) } : {}),
        ...(isWidget
          ? {
              fieldName: decoded(inherited(annotation, 'T')),
              fieldType: decoded(inherited(annotation, 'FT')),
              tooltip: decoded(inherited(annotation, 'TU'))
            }
          : {})
      }
    ];
  });
}

/** A file is read again when letters or words were added to it. Its pages are drawn once. */
const looksAt = new WeakMap();

/**
 * The pages as `planStructure` takes them.
 *
 * @param {Uint8Array} bytes - The file `openPdf` returned.
 * @param {PDFDocument} doc
 */
export async function readDocument(bytes, doc, { onPage } = {}) {
  const sources = doc.getPages();
  const pages = [];
  let total;
  try {
    total = await readPages(bytes, (content, index) => {
      const page = sources[index];
      if (!page) return;
      partJoinedSigns(content.characters);
      const { x, y, width, height } = page.getCropBox();
      pages.push({
        ...content,
        index,
        pageBox: [x, y, x + width, y + height],
        rotation: (((page.getRotation().angle || 0) % 360) + 360) % 360,
        annotations: annotationsOf(page)
      });
      onPage?.(index, sources.length);
    });
  } catch (error) {
    throw new RepairRefusal('damaged', 'The PDF cannot be read', { cause: error });
  }
  if (!total || total !== sources.length) {
    throw new RepairRefusal('damaged', 'The pages of the PDF cannot be counted');
  }
  if (!looksAt.has(doc)) looksAt.set(doc, new Map());
  const { module } = await usePdfium();
  markHiddenText(module, bytes, pages, looksAt.get(doc));
  markColouredPictures(module, bytes, pages);
  return pages.map(withTracedText);
}
