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
import { NS, childElements, firstChild } from '../../documents/ooxml/opcPackage.js';
import { RESERVED_TEXT, tokenize } from '../../../../shared/documentTranslation/markers.js';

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
  for (const node of childElements(paragraph)) {
    if (PROPERTIES.has(node.localName)) continue;
    if (node.localName !== 'r' || node.namespaceURI !== NS.a) {
      pieces.push({ node });
      continue;
    }
    const text = firstChild(node, 't')?.textContent ?? '';
    if (!text) continue;
    const look = lookOf(node);
    let at = 0;
    for (const match of text.matchAll(RESERVED_TEXT)) {
      if (match.index > at) pieces.push({ run: node, look, text: text.slice(at, match.index) });
      pieces.push({ run: node, look, literal: match[0] });
      at = match.index + match[0].length;
    }
    if (at < text.length) pieces.push({ run: node, look, text: text.slice(at) });
  }
  return pieces;
}

const isLink = piece => Boolean(firstChild(firstChild(piece.run, 'rPr'), 'hlinkClick'));

/**
 * The look most characters have. A link is never the main look next to other
 * text: words that end up outside its marker would become part of the link.
 */
function mainLookOf(texts) {
  const unlinked = texts.filter(piece => !isLink(piece) && piece.text.trim());
  const lengths = new Map();
  for (const piece of unlinked.length ? unlinked : texts) {
    lengths.set(piece.look, (lengths.get(piece.look) || 0) + piece.text.length);
  }
  return [...lengths].reduce((best, entry) => (entry[1] > best[1] ? entry : best), ['', 0])[0];
}

/**
 * Read a paragraph.
 *
 * @param {Element} paragraph - An `a:p`.
 * @returns {{ source: string, groups: Array, atoms: Array, main: Object,
 *   lead: string, tail: string } | null} Null when it holds no letters.
 */
export function readParagraph(paragraph) {
  const pieces = piecesOf(paragraph);
  const texts = pieces.filter(piece => piece.text);
  if (!texts.some(piece => /\p{L}/u.test(piece.text))) return null;

  const mainLook = mainLookOf(texts);
  const groups = [];
  const atoms = [];
  let source = '';
  let openLook = null;
  const close = () => {
    if (openLook !== null) source += `</g${groups.length}>`;
    openLook = null;
  };
  for (const piece of pieces) {
    if (!piece.text) {
      close();
      atoms.push(piece);
      source += `<x${atoms.length}/>`;
      continue;
    }
    if (piece.look !== openLook) {
      close();
      // A space between two looks needs no marker of its own.
      if (piece.look !== mainLook && piece.text.trim()) {
        groups.push(piece);
        openLook = piece.look;
        source += `<g${groups.length}>`;
      }
    }
    source += piece.text;
  }
  close();

  // Space at the ends is layout, not language: kept here, not sent.
  const lead = source.slice(0, source.length - source.trimStart().length);
  const tail = source.slice(source.trimEnd().length);
  return {
    source: source.trim(),
    lead,
    tail,
    groups,
    atoms,
    main: texts.find(piece => piece.look === mainLook)
  };
}

function setLanguage(run, language) {
  const props = firstChild(run, 'rPr');
  if (props && language) props.setAttribute('lang', language);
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
  const nodes = [];
  let look = read.main;
  for (const token of tokenize(read.lead + translation + read.tail)) {
    if (token.text) nodes.push(runLike(look, token.text, language));
    else if (token.open) look = read.groups[token.open - 1];
    else if (token.close) look = read.main;
    else {
      const atom = read.atoms[token.atom - 1];
      nodes.push(atom.literal ? runLike(atom, atom.literal, language) : atom.node.cloneNode(true));
    }
  }
  for (const node of childElements(paragraph)) {
    if (!PROPERTIES.has(node.localName)) paragraph.removeChild(node);
  }
  const end = firstChild(paragraph, 'endParaRPr');
  for (const node of nodes) paragraph.insertBefore(node, end);
}
