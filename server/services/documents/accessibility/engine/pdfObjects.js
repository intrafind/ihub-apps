// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Small helpers on pdf-lib's objects that every step of the repair uses.
 *
 * @module services/documents/accessibility/engine/pdfObjects
 */
import { PDFArray, PDFDict, PDFName, PDFNull, PDFRef, PDFStream } from 'pdf-lib';
import { unpack } from './unpack.js';

export const name = value => PDFName.of(value);

export const isName = (value, wanted) => value instanceof PDFName && value === name(wanted);

export { unpack as contentOf };

export function joinBytes(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const NEW_LINE = new Uint8Array([10]);

/** The instructions of a page: one stream, or several that are read as one. */
export function pageContent(page) {
  const { context } = page.doc;
  const contents = context.lookup(page.node.get(name('Contents')));
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map(item => context.lookup(item))
      : [contents];
  return joinBytes(
    streams.filter(item => item instanceof PDFStream).flatMap(item => [unpack(item), NEW_LINE])
  );
}

/** A dictionary entry as a dictionary, whatever else stands there. */
export function dictAt(dict, key) {
  const value = dict?.lookup(name(key));
  return value instanceof PDFDict ? value : value instanceof PDFStream ? value.dict : undefined;
}

export function listAt(dict, key) {
  const value = dict?.lookup(name(key));
  return value instanceof PDFArray ? value : undefined;
}

/** Text of a string object, or '' for anything else. */
export function textAt(dict, key) {
  const value = dict?.lookup(name(key));
  try {
    return typeof value?.decodeText === 'function' && !(value instanceof PDFName)
      ? value.decodeText()
      : '';
  } catch {
    return '';
  }
}

/** Numbers per object from which on the numbers are given anew. */
const SPARSE = 4;

/** Take every object out of the file that nothing refers to any more. */
export function removeUnused(doc) {
  const { context } = doc;
  const seen = new Set();
  const open = Object.values(context.trailerInfo).filter(Boolean);
  // One by one: a list can be longer than what a call takes.
  const add = items => {
    for (const item of items) open.push(item);
  };
  while (open.length) {
    const item = open.pop();
    if (item instanceof PDFRef) {
      if (seen.has(item)) continue;
      seen.add(item);
      const object = context.lookup(item);
      if (object) open.push(object);
    } else if (item instanceof PDFDict) add(item.values());
    else if (item instanceof PDFStream) add(item.dict.values());
    else if (item instanceof PDFArray) add(item.asArray());
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!seen.has(ref)) context.delete(ref);
  if (context.largestObjectNumber > SPARSE * seen.size) numberAgain(context);
}

/**
 * Numbers the objects from 1. A page taken out of a large document can carry
 * object 60,000 in a small file, and some programs take that for damage.
 */
function numberAgain(context) {
  const entries = context.enumerateIndirectObjects();
  const refs = new Map(entries.map(([ref], index) => [ref, PDFRef.of(index + 1)]));
  // A reference to nothing means null.
  const moved = value => (value instanceof PDFRef ? refs.get(value) || PDFNull : null);
  const done = new Set();
  const open = entries.map(([, object]) => object);
  for (const [key, value] of Object.entries(context.trailerInfo)) {
    if (value instanceof PDFRef) context.trailerInfo[key] = refs.get(value);
    else if (value) open.push(value);
  }
  while (open.length) {
    const item = open.pop();
    if (done.has(item)) continue;
    done.add(item);
    if (item instanceof PDFStream) open.push(item.dict);
    else if (item instanceof PDFDict) {
      for (const [key, value] of item.entries()) {
        const ref = moved(value);
        if (ref) item.set(key, ref);
        else open.push(value);
      }
    } else if (item instanceof PDFArray) {
      item.asArray().forEach((value, index) => {
        const ref = moved(value);
        if (ref) item.set(index, ref);
        else open.push(value);
      });
    }
  }
  for (const [ref] of entries) context.delete(ref);
  context.largestObjectNumber = 0;
  for (const [ref, object] of entries) context.assign(refs.get(ref), object);
}
