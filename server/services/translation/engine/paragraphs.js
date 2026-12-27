// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A DrawingML paragraph (`a:p`, the text of PowerPoint) as one text with
 * markers, and back.
 *
 * PowerPoint splits a sentence into runs whenever something changes, often in
 * the middle of a word and for reasons nobody sees (a spelling mark). Runs
 * that look the same are joined. The look most of the paragraph has gets no
 * marker, so most paragraphs are plain text for the model.
 *
 * @module services/translation/engine/paragraphs
 */
import { NS, childElements, descendants, firstChild } from '../../documents/ooxml/opcPackage.js';
import { markText, piecesFor, splitAtReserved } from './markedText.js';

/** Attributes of a run that do not change how it looks. */
const INVISIBLE_ATTRIBUTES = new Set([
  'lang',
  'altLang',
  'dirty',
  'err',
  'smtClean',
  'smtId',
  'noProof'
]);

/** Children of a paragraph that are not its content. */
const PROPERTIES = new Set(['pPr', 'endParaRPr']);

/** What a run looks like, as a comparable text. */
function lookOf(run) {
  const props = firstChild(run, 'rPr');
  if (!props) return '';
  const attributes = [];
  for (let i = 0; i < props.attributes.length; i += 1) {
    const { name, value } = props.attributes.item(i);
    if (!INVISIBLE_ATTRIBUTES.has(name) && !name.startsWith('xmlns')) {
      attributes.push(`${name}=${value}`);
    }
  }
  const children = childElements(props).map(child =>
    child.toString().replace(/ xmlns(:\w+)?="[^"]*"/g, '')
  );
  attributes.sort((a, b) => a.localeCompare(b));
  return `${attributes.join(';')}|${children.join('')}`;
}

/** The content of a paragraph in order: texts with a look, and everything else. */
function piecesOf(paragraph) {
  const pieces = [];
  let runs = [];
  const endRuns = () => {
    pieces.push(...splitAtReserved(runs));
    runs = [];
  };
  for (const node of childElements(paragraph)) {
    if (PROPERTIES.has(node.localName)) continue;
    if (node.localName !== 'r' || node.namespaceURI !== NS.a) {
      endRuns();
      pieces.push({ node });
      continue;
    }
    const text = firstChild(node, 't')?.textContent;
    if (text) runs.push({ run: node, look: lookOf(node), text });
  }
  endRuns();
  return pieces;
}

const isLink = piece => Boolean(firstChild(firstChild(piece.run, 'rPr'), 'hlinkClick'));

/**
 * Read a paragraph.
 *
 * @param {Element} paragraph - An `a:p`.
 * @returns {Object|null} See `markText`.
 */
export const readParagraph = paragraph => markText(piecesOf(paragraph), { isLink });

function setLanguage(run, language) {
  if (!language) return;
  let props = firstChild(run, 'rPr');
  if (!props) {
    props = run.ownerDocument.createElementNS(NS.a, 'a:rPr');
    run.insertBefore(props, run.firstChild);
  }
  props.setAttribute('lang', language);
}

function runLike(piece, text, language) {
  const run = piece.run.cloneNode(true);
  firstChild(run, 't').textContent = text;
  setLanguage(run, language);
  return run;
}

/**
 * Write a translation into the paragraph it was read from. The translation
 * must hold the same markers (`sameMarkers`), or none at all.
 *
 * @param {Element} paragraph
 * @param {Object} read - What {@link readParagraph} returned for it.
 * @param {string} translation
 * @param {{ language?: string }} [options] - Language tag of the new text, for the spelling check.
 */
export function writeParagraph(paragraph, read, translation, { language } = {}) {
  const nodes = piecesFor(read, translation).map(({ piece, text }) =>
    text === undefined ? piece.node.cloneNode(true) : runLike(piece, text, language)
  );
  for (const node of childElements(paragraph)) {
    if (!PROPERTIES.has(node.localName)) paragraph.removeChild(node);
  }
  const end = firstChild(paragraph, 'endParaRPr');
  for (const node of nodes) paragraph.insertBefore(node, end);
}

/**
 * A paragraph as a text to translate, or null when it holds no letters.
 *
 * @param {Element} paragraph
 * @returns {{ source: string, write: (translation: string, options?: Object) => boolean } | null}
 *   `write` returns false when the text had to stay.
 */
export function paragraphText(paragraph) {
  const read = readParagraph(paragraph);
  if (!read) return null;
  return {
    source: read.source,
    write(translation, options) {
      writeParagraph(paragraph, read, translation, options);
      return true;
    }
  };
}

/** Every paragraph with letters below `root`, in the order of the file. */
export function paragraphTextsOf(root) {
  return descendants(root, 'p')
    .filter(node => node.namespaceURI === NS.a)
    .map(paragraphText)
    .filter(Boolean);
}
