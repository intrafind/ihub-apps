// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** A paragraph longer than this is read sentence by sentence. */
export const PIECE_CHARS = 400;

/** A blank line ends a paragraph; an address may run over single line breaks. */
const PARAGRAPH = /\n[^\S\n]*\n\s*/g;

/**
 * The end of a sentence: a full stop after a word of four letters or more, so
 * "Dr. Koch" and "Prof. Weber" stay together, and a capital letter after it.
 */
const SENTENCE = /(?<=\p{Ll}{4}[.!?]["”“»)]?)\s+(?=["„“«(]?\p{Lu})/gu;

function splitAt(text, regex) {
  const pieces = [];
  let from = 0;
  for (const match of text.matchAll(regex)) {
    const end = match.index + match[0].length;
    pieces.push({ start: from, text: text.slice(from, end) });
    from = end;
  }
  pieces.push({ start: from, text: text.slice(from) });
  return pieces;
}

/**
 * A text in pieces the entity model of the browser reads one by one (#4437):
 * what was typed before stays the same piece, so only the piece the person
 * works on is read again. The pieces joined are the text.
 *
 * @param {string} text
 * @returns {Array<{start: number, text: string}>}
 */
export function textPieces(text) {
  const pieces = [];
  for (const paragraph of splitAt(text, PARAGRAPH)) {
    if (paragraph.text.length <= PIECE_CHARS) {
      pieces.push(paragraph);
      continue;
    }
    // Sentences together up to the limit, counted from the paragraph's start.
    let open = null;
    for (const sentence of splitAt(paragraph.text, SENTENCE)) {
      if (open && open.text.length + sentence.text.length > PIECE_CHARS) {
        pieces.push(open);
        open = null;
      }
      if (open) open.text += sentence.text;
      else open = { start: paragraph.start + sentence.start, text: sentence.text };
    }
    if (open) pieces.push(open);
  }
  return pieces.filter(piece => piece.text.trim());
}
