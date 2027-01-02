// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the file says about itself: its bookmarks and its title.
 *
 * @module services/documents/accessibility/engine/structure/outline
 */
import { PDFDict, PDFName } from 'pdf-lib';

const MOST = 5000;

/** The bookmarks in their order, with their depth from 1. */
export function bookmarksOf(doc) {
  const found = [];
  const seen = new Set();
  const visit = (first, depth) => {
    for (let at = first; at && !seen.has(at) && found.length < MOST;) {
      seen.add(at);
      const title = at.lookup(PDFName.of('Title'));
      if (typeof title?.decodeText === 'function') found.push({ title: title.decodeText(), depth });
      if (depth < 12) visit(at.lookupMaybe(PDFName.of('First'), PDFDict), depth + 1);
      at = at.lookupMaybe(PDFName.of('Next'), PDFDict);
    }
  };
  try {
    const outlines = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
    visit(outlines?.lookupMaybe(PDFName.of('First'), PDFDict), 1);
  } catch {
    // Damaged bookmarks say nothing.
  }
  return found;
}

const NO_TITLE =
  /^(microsoft (word|powerpoint|excel)|untitled|unbenannt|ohne titel|dokument\d*|document\d*|präsentation\d*|presentation\d*|powerpoint|slide \d|folie \d|titel|title|layout \d|print|druck|\d+)\b/i;
const FILE_NAME =
  /\.(docx?|pdf|indd|xlsx?|pptx?|odt|rtf|qxd|cdr|ai|tex|fm|p65|pmd)$|^\S*[_\\/]\S*$|^[\w.-]*\d{4,}[\w.-]*$/i;

/** The title in the metadata when a person wrote it. */
export function metaTitleOf(doc, text) {
  let title;
  try {
    title = doc
      ?.getTitle?.()
      ?.replace(/^\(?Microsoft (Word|PowerPoint|Excel) - (.*?)\)?$/i, '$2')
      .replace(/\s+/g, ' ')
      .trim();
  } catch {
    return '';
  }
  if (!title || title.length < 4 || !/\p{L}{3}/u.test(title)) return '';
  if (NO_TITLE.test(title) || FILE_NAME.test(title)) return '';
  // `hhp 2008 Band1`: no word in it stands in the document.
  const known = text.toLowerCase();
  const words = title.toLowerCase().match(/\p{L}{4,}/gu) || [];
  if (!words.some(word => known.includes(word))) return '';
  // One word that the document does not know is a working name.
  if (!/\s/.test(title) && !text.toLowerCase().includes(title.toLowerCase())) return '';
  return title;
}
