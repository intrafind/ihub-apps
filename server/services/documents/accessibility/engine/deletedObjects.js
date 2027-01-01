// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the author of a file deleted stays deleted: comments, pictures and pages that are still in the
 * file, but that no viewer shows.
 *
 * @module services/documents/accessibility/engine/deletedObjects
 */
import { PDFArray, PDFDict, PDFDocument, PDFNull, PDFRef, PDFStream } from 'pdf-lib';
import { readCrossReferences } from './crossReferences.js';
import { dictAt, isName, listAt, name } from './pdfObjects.js';
import { usePdfium } from './readDocument.js';

/** The longest side of a page that is drawn to compare its look. */
const LONGEST_SIDE = 800;
/** Draw also comments and fields. */
const WITH_ANNOTATIONS = 1;
/** So many times the pages are drawn to find the one object that they need. */
const MOST_TRIALS = 40;
/** Lists in which a missing part leaves no gap. */
const WITHOUT_GAPS = new Set(['Annots', 'Kids', 'Fields', 'K', 'Contents']);

const dictOf = object => (object instanceof PDFStream ? object.dict : object);
const isKind = (object, kind, key = 'Type') =>
  object instanceof PDFDict && isName(object.lookup(name(key)), kind);
const isPage = object => isKind(object, 'Page');
/** A comment stands on a page, and nothing else needs it. Links and fields are parts of the page. */
const isComment = object =>
  object instanceof PDFDict &&
  object.has(name('Subtype')) &&
  object.has(name('Rect')) &&
  !['Link', 'Widget'].some(kind => isKind(object, kind, 'Subtype'));

/** Every object that can be reached from some others, `leave` says which are not followed. */
function reachable(context, from, leave = () => false) {
  const seen = new Set();
  const open = [...from];
  const add = value => {
    if (value instanceof PDFRef) {
      if (seen.has(value) || leave(value)) return;
      seen.add(value);
    }
    open.push(value);
  };
  while (open.length) {
    const value = open.pop();
    const object = dictOf(value instanceof PDFRef ? context.lookup(value) : value);
    if (object instanceof PDFDict) {
      for (const item of object.values()) add(item);
    } else if (object instanceof PDFArray) for (const item of object.asArray()) add(item);
  }
  return seen;
}

/** Takes references out of the whole file, as if nothing had ever stood there. */
function forget(context, isGone) {
  const seen = new Set();
  const clean = (value, key = '') => {
    const object = dictOf(value);
    if (seen.has(object)) return;
    seen.add(object);
    if (object instanceof PDFDict) {
      for (const [entry, item] of object.entries()) {
        if (item instanceof PDFRef && isGone(item)) object.delete(entry);
        else clean(item, entry.decodeText());
      }
    } else if (object instanceof PDFArray) {
      for (let at = object.size() - 1; at >= 0; at -= 1) {
        const item = object.get(at);
        if (!(item instanceof PDFRef && isGone(item))) clean(item);
        else if (WITHOUT_GAPS.has(key)) object.remove(at);
        else object.set(at, PDFNull);
      }
    }
  };
  /** Lists of their own, which are cleaned in the name of the entry that leads to them. */
  const lists = new Map();
  for (const [, object] of context.enumerateIndirectObjects()) {
    const dict = dictOf(object);
    if (!(dict instanceof PDFDict)) continue;
    for (const [key, item] of dict.entries()) {
      const list = item instanceof PDFRef && !isGone(item) ? context.lookup(item) : null;
      if (list instanceof PDFArray) lists.set(list, key.decodeText());
    }
  }
  for (const [list, key] of lists) clean(list, key);
  for (const [, object] of context.enumerateIndirectObjects()) clean(object);
}

function withoutObjects(doc, refs) {
  for (const ref of refs) doc.context.delete(ref);
  forget(doc.context, ref => refs.has(ref));
}

/** How a viewer draws some pages: `{ count, looks }`, or null when it cannot open the file. */
async function looksOf(bytes, pages, flags) {
  const { module } = await usePdfium();
  const at = module.wasmExports.malloc(bytes.length);
  module.HEAPU8.set(bytes, at);
  const document = module._FPDF_LoadMemDocument(at, bytes.length, 0);
  try {
    if (!document) return null;
    const looks = pages.map(index => {
      const page = module._FPDF_LoadPage(document, index);
      if (!page) return null;
      const [wide, tall] = [module._FPDF_GetPageWidthF(page), module._FPDF_GetPageHeightF(page)];
      const scale = LONGEST_SIDE / Math.max(wide, tall, 1);
      const [width, height] = [wide, tall].map(side => Math.max(1, Math.ceil(side * scale)));
      const bitmap = module._FPDFBitmap_Create(width, height, 0);
      module._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
      module._FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, flags);
      const from = module._FPDFBitmap_GetBuffer(bitmap);
      const look = module.HEAPU8.slice(from, from + width * height * 4);
      module._FPDFBitmap_Destroy(bitmap);
      module._FPDF_ClosePage(page);
      return look;
    });
    return { count: module._FPDF_GetPageCount(document), looks };
  } finally {
    if (document) module._FPDF_CloseDocument(document);
    module.wasmExports.free(at);
  }
}

/** In how many places two looks differ. */
function difference(some, others) {
  if (some?.count !== others?.count) return Infinity;
  let sum = 0;
  some?.looks.forEach((one, index) => {
    const other = others.looks[index];
    if (one?.length !== other?.length) sum = Infinity;
    else if (one) for (let at = 0; at < one.length; at += 1) if (one[at] !== other[at]) sum += 1;
  });
  return sum;
}

const SAVING = { updateFieldAppearances: false, addDefaultPage: false };

/** The file without some objects, or null when it cannot be written without them. */
async function without(bytes, refs) {
  const copy = await PDFDocument.load(bytes, { updateMetadata: false });
  withoutObjects(copy, refs);
  try {
    copy.getPages();
    return await copy.save(SAVING);
  } catch {
    return null;
  }
}

/** Objects that the newest list does not have, and how sure it is that the author deleted them. */
function sortObjects({ context }, list) {
  const objects = context.enumerateIndirectObjects();
  const alive = new Set(
    objects
      .filter(([ref]) => list.get(ref.objectNumber)?.generation === ref.generationNumber)
      .map(([ref]) => ref.objectNumber)
  );
  const used = reachable(context, Object.values(context.trailerInfo).filter(Boolean));
  /** Another object has the number now. */
  const replaced = new Set();
  /** An older list has them as used. */
  const deleted = new Set();
  /** No list ever had them as used. */
  const unlisted = new Set();
  const comments = { deleted: new Set(), unlisted: new Set() };
  for (const [ref, object] of objects) {
    if (!used.has(ref)) continue;
    const entry = list.get(ref.objectNumber);
    if (!entry || entry.isFree) {
      if (isComment(object)) comments[entry?.wasUsed ? 'deleted' : 'unlisted'].add(ref);
      else (entry?.wasUsed ? deleted : unlisted).add(ref);
    } else if (entry.generation !== ref.generationNumber && alive.has(ref.objectNumber)) {
      replaced.add(ref);
    }
  }
  return { replaced, deleted, unlisted, comments };
}

/** The pages that one of these objects can change. */
function pagesWith(doc, refs) {
  const pages = doc.getPages();
  const all = pages.map((_, index) => index);
  const isTree = ref => ['Page', 'Pages'].some(kind => isKind(doc.context.lookup(ref), kind));
  // Without one of its pages, the others have other numbers.
  if ([...refs].some(isTree)) return all;
  return all.filter(index => {
    for (const ref of reachable(doc.context, [pages[index].node], isTree)) {
      if (refs.has(ref)) return true;
    }
    return false;
  });
}

/**
 * Takes out of a file what its author deleted: what the newest list of the file does not have.
 *
 * A deleted comment always goes, also when a viewer still shows it, as some do for lists in tables.
 * Of the other parts of a page, those stay that a viewer shows: some programs write wrong lists.
 *
 * @param {PDFDocument} doc
 * @param {Uint8Array} bytes - The file that `doc` was read from.
 * @param {Uint8Array} [original] - The same before its protection was taken away, which makes the
 *   lists anew but keeps the numbers.
 * @returns {Promise<Uint8Array|null>} The file without them, or null when nothing was deleted.
 */
export async function dropDeleted(doc, bytes, original = bytes) {
  const list = readCrossReferences(original);
  // A list without the root of the file is wrong, and a viewer makes its own.
  if (list?.get(doc.context.trailerInfo.Root?.objectNumber)?.isFree !== false) return null;
  const { replaced, deleted, unlisted, comments } = sortObjects(doc, list);
  const sets = [replaced, deleted, unlisted, comments.deleted, comments.unlisted];
  if (sets.every(({ size }) => !size)) return null;
  const pages = pagesWith(doc, new Set([...deleted, ...unlisted]));
  const gone = new Set([...replaced, ...comments.deleted]);
  let isWrong = false;
  if (unlisted.size) {
    // Nobody deleted them. When a page needs one, the list is wrong, and all of them stay.
    const [all, rest] = [await without(bytes, new Set()), await without(bytes, unlisted)];
    const look = async file => file && looksOf(file, pages, 0);
    isWrong = !rest || difference(await look(all), await look(rest)) > 0;
  }
  if (!isWrong) for (const ref of [...unlisted, ...comments.unlisted]) gone.add(ref);
  const wanted = deleted.size ? await looksOf(bytes, pages, WITH_ANNOTATIONS) : null;
  const errorOf = async refs => {
    const file = await without(bytes, refs);
    return file ? difference(wanted, await looksOf(file, pages, WITH_ANNOTATIONS)) : Infinity;
  };
  let trials = 0;
  let error = null;
  const open = deleted.size ? [[...deleted]] : [];
  while (open.length && trials < MOST_TRIALS) {
    const refs = open.pop();
    const next = new Set([...gone, ...refs]);
    const own = await errorOf(next);
    trials += 1;
    if (own) error ??= await errorOf(gone);
    if (!own || (own <= error && own < Infinity)) {
      error = own;
      for (const ref of refs) gone.add(ref);
    } else if (refs.length > 1) {
      const half = refs.length >> 1;
      open.push(refs.slice(half), refs.slice(0, half));
    }
  }
  return without(bytes, gone);
}

/**
 * Takes out what is still in the file although it stands on no page: pages that are not in the
 * document any more, to which a link still leads, and comments that another comment answers.
 *
 * @param {PDFDocument} doc
 */
export function dropRemains(doc) {
  const { context, catalog } = doc;
  const pages = doc.getPages();
  const kept = new Set(pages.map(({ ref }) => ref));
  const onPages = new Set();
  const annotations = [];
  for (const page of pages) {
    for (const ref of listAt(page.node, 'Annots')?.asArray() || []) {
      onPages.add(ref);
      annotations.push(context.lookup(ref));
    }
  }
  for (const annotation of annotations) {
    if (!(annotation instanceof PDFDict)) continue;
    const isWindow = isKind(annotation, 'Popup', 'Subtype');
    for (const key of ['IRT', 'Popup', ...(isWindow ? ['Parent'] : [])]) {
      const ref = annotation.get(name(key));
      if (ref instanceof PDFRef && !onPages.has(ref)) annotation.delete(name(key));
    }
  }
  // Pages that a script can add stand in lists of their own.
  const names = dictAt(catalog, 'Names');
  const templates = ['Pages', 'Templates'].map(key => names?.get(name(key))).filter(Boolean);
  const spare = templates.length ? reachable(context, templates) : new Set();
  const gone = new Set(
    context
      .enumerateIndirectObjects()
      .filter(([ref, object]) => isPage(object) && !kept.has(ref) && !spare.has(ref))
      .map(([ref]) => ref)
  );
  if (gone.size) withoutObjects(doc, gone);
}
