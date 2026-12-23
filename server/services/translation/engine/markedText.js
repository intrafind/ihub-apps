// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The runs of a paragraph as one text with markers, and back. What a run is,
 * and what it looks like, is the business of the file format.
 *
 * The look most of the paragraph has gets no marker, so most paragraphs are
 * plain text for the model.
 *
 * @module services/translation/engine/markedText
 */
import { RESERVED_TEXT, tokenize } from '../../../../shared/documentTranslation/markers.js';

/**
 * @typedef {Object} Piece - A part of a paragraph.
 * @property {string} [text] - Text to translate.
 * @property {string} [literal] - Text that reads like a marker and stays.
 * @property {string} [look] - Of a text; the same look means the same formatting.
 */

/**
 * Split the texts of runs that stand next to each other where the document
 * itself holds something that reads like a marker. Such a piece can go across
 * runs, so it is looked for in the joined text.
 *
 * @param {Piece[]} runs - Texts only.
 * @returns {Piece[]}
 */
export function splitAtReserved(runs) {
  const joined = runs.map(({ text }) => text).join('');
  const reserved = [...joined.matchAll(RESERVED_TEXT)].map(({ index, 0: found }) => ({
    from: index,
    to: index + found.length
  }));
  const pieces = [];
  let start = 0;
  for (const { text, ...rest } of runs) {
    const end = start + text.length;
    let at = start;
    for (const { from, to } of reserved) {
      if (to <= at || from >= end) continue;
      if (from > at) pieces.push({ ...rest, text: joined.slice(at, from) });
      const stop = Math.min(to, end);
      pieces.push({ ...rest, literal: joined.slice(Math.max(from, at), stop) });
      at = stop;
    }
    if (at < end) pieces.push({ ...rest, text: joined.slice(at, end) });
    start = end;
  }
  return pieces;
}

/**
 * The look most characters have. A link is never the main look next to other
 * text: words that end up outside its marker would become part of the link.
 */
function mainLookOf(texts, isLink) {
  const unlinked = texts.filter(piece => !isLink(piece) && piece.text.trim());
  const lengths = new Map();
  for (const piece of unlinked.length ? unlinked : texts) {
    lengths.set(piece.look, (lengths.get(piece.look) || 0) + piece.text.length);
  }
  return [...lengths].reduce((best, entry) => (entry[1] > best[1] ? entry : best), ['', 0])[0];
}

const spaceAtEnds = source => ({
  lead: source.slice(0, source.length - source.trimStart().length),
  tail: source.slice(source.trimEnd().length)
});

/**
 * Join the pieces of a paragraph to one text with markers.
 *
 * @param {Piece[]} pieces - A piece without `text` becomes an `<x…/>`.
 * @param {Object} options
 * @param {(piece: Piece) => boolean} options.isLink
 * @param {(source: string) => { lead: string, tail: string }} [options.endsOf] - What stays
 *   outside the text to translate; the space at both ends by default.
 * @returns {{ source: string, groups: Piece[], atoms: Piece[], main: Piece,
 *   lead: string, tail: string } | null} Null when they hold no letters.
 */
export function markText(pieces, { isLink, endsOf = spaceAtEnds }) {
  const texts = pieces.filter(piece => piece.text);
  if (!texts.some(piece => /\p{L}/u.test(piece.text))) return null;

  const mainLook = mainLookOf(texts, isLink);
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

  // What stands at the ends is layout, not language: kept here, not sent.
  const { lead, tail } = endsOf(source);
  return {
    source: source.slice(lead.length, source.length - tail.length),
    lead,
    tail,
    groups,
    atoms,
    main: texts.find(piece => piece.look === mainLook)
  };
}

/**
 * The pieces of a translated paragraph, in the order of the translation. It
 * must hold the same markers as the source, or none at all.
 *
 * @param {Object} read - What {@link markText} returned.
 * @param {string} translation
 * @returns {Array<{ piece: Piece, text?: string }>} Without `text`: the piece as it was.
 */
export function piecesFor(read, translation) {
  const out = [];
  let look = read.main;
  for (const token of tokenize(read.lead + translation + read.tail)) {
    if (token.text) out.push({ piece: look, text: token.text });
    else if (token.open) look = read.groups[token.open - 1];
    else if (token.close) look = read.main;
    else {
      const atom = read.atoms[token.atom - 1];
      out.push(atom.literal ? { piece: atom, text: atom.literal } : { piece: atom });
    }
  }
  return out;
}
