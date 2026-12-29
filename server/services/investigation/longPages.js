// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A text without pages is one page, however long. A model reads it in parts; in the result every
 * part is that one page again, with its passages at their place in the whole text.
 *
 * @module services/investigation/longPages
 */
import { protectedUnits } from './checks.js';
import { texts } from './report.js';
import { splitUnits } from './units.js';

/** Longest text a model reads at once, in characters. A dense page of paper has about 5000. */
export const MAX_PART_CHARS = 6000;

/** Where to cut: after a paragraph, a line, a sentence or a word, not in the first half. */
function cutAt(text) {
  for (const mark of ['\n\n', '\n', '. ', ' ']) {
    const at = text.lastIndexOf(mark, MAX_PART_CHARS - mark.length);
    if (at > MAX_PART_CHARS / 2) return at + mark.length;
  }
  return MAX_PART_CHARS;
}

function partsOf({ page, text }) {
  const parts = [];
  let offset = 0;
  while (text.length - offset > MAX_PART_CHARS) {
    const length = cutAt(text.slice(offset, offset + MAX_PART_CHARS));
    parts.push({ page, offset, text: text.slice(offset, offset + length) });
    offset += length;
  }
  parts.push({ page, offset, text: text.slice(offset) });
  return parts;
}

/**
 * @param {Array<{ id: string, title: string, pages: Array<{ page: number, text: string }> }>} documents
 * @returns {{ documents: Object[], restore: (result: Object, language: string) => Object }}
 *   `documents` for the pipeline; `restore` gives its result the pages of the case again.
 */
export function splitLongPages(documents) {
  const places = new Map();
  const split = documents.map(document => {
    // A page without text has nothing to read.
    const pages = document.pages.filter(({ text }) => text.trim());
    if (pages.every(({ text }) => text.length <= MAX_PART_CHARS)) return { ...document, pages };
    const parts = pages.flatMap(page => {
      const marked = [...protectedUnits(splitUnits(page.text))];
      const read = partsOf(page).filter(({ text }) => text.trim());
      return read.map(part => ({
        ...part,
        protected: marked.map(u => [u.start - part.offset, u.end - part.offset])
      }));
    });
    places.set(document.id, parts);
    return {
      ...document,
      pages: parts.map((part, index) => ({
        page: index + 1,
        text: part.text,
        protected: part.protected
      }))
    };
  });
  return {
    documents: split,
    restore: (result, language) => (places.size ? restored(result, language, places) : result)
  };
}

function restored(result, language, places) {
  const say = texts(language);
  const titles = new Map(result.documents.map(document => [document.id, document]));
  const placeOf = (docId, page) => places.get(docId)?.[page - 1];
  // A sentence that quotes its source names the page in words.
  const reworded = (result.statements || [])
    .filter(({ verbatim, docId }) => verbatim && places.has(docId))
    .map(({ docId, page, source }) => {
      const quoted = number => say.quoted(titles.get(docId), number, source.quote);
      return [quoted(page), quoted(placeOf(docId, page).page)];
    })
    .filter(([before, after]) => before !== after);
  // In two passes, so that a new page number is never taken for one still to replace.
  const mark = index => `\u0000${index}\u0000`;
  const reword = text => {
    const marked = reworded.reduce((now, [before], i) => now.replaceAll(before, mark(i)), text);
    return reworded.reduce((now, [, after], i) => now.replaceAll(mark(i), () => after), marked);
  };
  const walk = value => {
    if (typeof value === 'string') return reword(value);
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    const copy = Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, key === 'quote' ? entry : walk(entry)])
    );
    const place = Number.isInteger(value.page) && placeOf(value.docId, value.page);
    if (place) {
      copy.page = place.page;
      if (Array.isArray(value.spans)) {
        copy.spans = value.spans.map(([start, end]) => [start + place.offset, end + place.offset]);
      }
    }
    return copy;
  };
  return walk(result);
}
