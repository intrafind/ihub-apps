// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Character offsets for the tokens of an entity model (#4433 slice 3).
 *
 * The tokenizer library gives tokens and ids, not where each token sits in the
 * text. A token classifier's labels are worth nothing without that, so this
 * module finds each token in the text: it strips the tokenizer's word markers
 * (`##` of WordPiece, `▁` of SentencePiece, `Ġ` of byte-level BPE), folds
 * case and accents on both sides (uncased tokenizers lowercase and strip
 * accents), and walks the text from left to right. Pure and dependency-free,
 * so the server and the browser model (#4437) align tokens the same way.
 *
 * @module shared/guardrails/entities/align
 */

const COMBINING_MARKS = /\p{M}/gu;
const WORD_MARKERS = /^(##|▁|Ġ|Ċ)/u;
const SPACE = /\s/u;
const PUNCTUATION_ONLY = /^[\p{P}\p{S}]+$/u;

/**
 * Fold one character the way uncased tokenizers do: lowercase, without
 * accents, in compatibility form.
 *
 * @param {string} char
 * @returns {string}
 */
function fold(char) {
  return char.normalize('NFKD').replace(COMBINING_MARKS, '').toLowerCase();
}

/**
 * The folded text and, for each folded character, the index of the character
 * of the original text it comes from.
 *
 * @param {string} text
 * @returns {{folded: string, origin: number[]}}
 */
export function foldWithOrigin(text) {
  let folded = '';
  const origin = [];
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    const char = String.fromCodePoint(codePoint);
    const part = fold(char);
    for (let k = 0; k < part.length; k++) origin.push(index);
    folded += part;
    index += char.length;
  }
  return { folded, origin };
}

/**
 * Whether a token continues the word of the token before it. A token of
 * punctuation only never does.
 *
 * @param {string} token
 * @param {'wordpiece'|'sentencepiece'|'bytelevel'} style
 * @returns {boolean}
 */
export function isContinuation(token, style) {
  const piece = token.replace(WORD_MARKERS, '');
  // Punctuation after a word ("Müller,") is not part of it.
  if (PUNCTUATION_ONLY.test(piece)) return false;
  if (style === 'wordpiece') return token.startsWith('##');
  return !(token.startsWith('▁') || token.startsWith('Ġ'));
}

/**
 * The word-marker style of a tokenizer, read from its `tokenizer.json`.
 *
 * @param {Object} tokenizerJson
 * @returns {'wordpiece'|'sentencepiece'|'bytelevel'}
 */
export function markerStyle(tokenizerJson) {
  const type = tokenizerJson?.model?.type;
  if (type === 'WordPiece') return 'wordpiece';
  const pre = JSON.stringify(tokenizerJson?.pre_tokenizer || {});
  if (type === 'BPE' && pre.includes('ByteLevel')) return 'bytelevel';
  return 'sentencepiece';
}

/**
 * Find each token in the text.
 *
 * A token the text does not contain where expected (an unknown token, a byte
 * fallback piece) gets the characters up to the next space, or no characters
 * when it cannot be placed, so one odd token never shifts the rest.
 *
 * @param {string} text
 * @param {string[]} tokens - Without special tokens
 * @param {Object} [options]
 * @param {string} [options.unknownToken] - The tokenizer's unknown token, such as `[UNK]`
 * @returns {Array<{start: number, end: number}>} One range per token; `start === end` when not placed
 */
export function alignTokens(text, tokens, { unknownToken = '[UNK]' } = {}) {
  const { folded, origin } = foldWithOrigin(text);
  const endOf = position => (position < origin.length ? origin[position] : text.length);
  const ranges = [];
  let cursor = 0;
  for (const token of tokens) {
    while (cursor < folded.length && SPACE.test(folded[cursor])) cursor += 1;
    const piece = token === unknownToken ? '' : fold(token.replace(WORD_MARKERS, ''));
    if (!piece) {
      if (token === unknownToken) {
        let stop = cursor;
        while (stop < folded.length && !SPACE.test(folded[stop])) stop += 1;
        ranges.push({ start: endOf(cursor), end: endOf(stop) });
        cursor = stop;
      } else {
        ranges.push({ start: endOf(cursor), end: endOf(cursor) });
      }
      continue;
    }
    let at = folded.startsWith(piece, cursor) ? cursor : folded.indexOf(piece, cursor);
    // Never jump far ahead for a short piece: it would swallow the tokens between.
    if (at < 0 || at - cursor > 32) {
      ranges.push({ start: endOf(cursor), end: endOf(cursor) });
      continue;
    }
    const end = at + piece.length;
    ranges.push({ start: endOf(at), end: endOf(end) });
    cursor = end;
  }
  return ranges;
}
