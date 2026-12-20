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
 * The folded text and, for each folded character, where the character of the
 * original text it comes from starts (`origin`) and ends (`originEnd`). A
 * character that folds into several (`ﬁ` into `fi`) gives each of them its
 * whole range, so a token holding one of them still covers it.
 *
 * @param {string} text
 * @returns {{folded: string, origin: number[], originEnd: number[]}}
 */
export function foldWithOrigin(text) {
  let folded = '';
  const origin = [];
  const originEnd = [];
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    const char = String.fromCodePoint(codePoint);
    const part = fold(char);
    for (let k = 0; k < part.length; k++) {
      origin.push(index);
      originEnd.push(index + char.length);
    }
    folded += part;
    index += char.length;
  }
  return { folded, origin, originEnd };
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
  const piece = pieceText(token, style);
  // Punctuation after a word ("Müller,") is not part of it.
  if (PUNCTUATION_ONLY.test(piece)) return false;
  if (style === 'wordpiece') return token.startsWith('##');
  return !(token.startsWith('▁') || token.startsWith('Ġ'));
}

/**
 * For each token, whether it continues the word before it; `null` for a lone
 * word marker, which only starts the next token's word. A token after
 * opening punctuation starts a word of its own: with SentencePiece, "(Berlin)"
 * is `▁(`, `Berlin`, `)`, and "Berlin" must not take the label of "(".
 *
 * @param {string[]} tokens
 * @param {'wordpiece'|'sentencepiece'|'bytelevel'} style
 * @returns {Array<boolean|null>}
 */
export function continuationFlags(tokens, style) {
  const flags = [];
  let afterMarker = false;
  let afterPunctuation = false;
  tokens.forEach((token, k) => {
    if (token === '▁' || token === 'Ġ') {
      flags.push(null);
      afterMarker = true;
      return;
    }
    flags.push(!afterMarker && !afterPunctuation && k > 0 && isContinuation(token, style));
    const piece = pieceText(token, style);
    afterMarker = false;
    afterPunctuation = piece.length > 0 && PUNCTUATION_ONLY.test(piece);
  });
  return flags;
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
 * The text of a token without its word marker. A byte-level token is decoded
 * from its byte characters first ("âĢľ" is "“"); a token that holds only
 * part of a character stays as it is.
 */
function pieceText(token, style) {
  if (style !== 'bytelevel') return token.replace(WORD_MARKERS, '');
  const table = byteTable();
  const bytes = [];
  for (const char of token) {
    const byte = table.get(char);
    if (byte === undefined) return token.replace(WORD_MARKERS, '');
    bytes.push(byte);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes)).trimStart();
  } catch {
    return token.replace(WORD_MARKERS, '');
  }
}

/** The byte each character of a byte-level BPE token stands for (the GPT-2 table). */
let byteOfChar = null;
function byteTable() {
  if (byteOfChar) return byteOfChar;
  byteOfChar = new Map();
  let extra = 0;
  for (let byte = 0; byte < 256; byte++) {
    const printable =
      (byte >= 33 && byte <= 126) || (byte >= 161 && byte <= 172) || (byte >= 174 && byte <= 255);
    byteOfChar.set(String.fromCodePoint(printable ? byte : 256 + extra++), byte);
  }
  return byteOfChar;
}

/**
 * Find byte-level BPE tokens in the text by their bytes. A token can hold
 * part of a character (`ü` is two bytes); each part covers the whole
 * character.
 */
function alignByteLevel(text, tokens) {
  const table = byteTable();
  const bytes = [];
  const charStart = [];
  const charEnd = [];
  const encoder = new TextEncoder();
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index));
    for (const byte of encoder.encode(char)) {
      bytes.push(byte);
      charStart.push(index);
      charEnd.push(index + char.length);
    }
    index += char.length;
  }
  const isSpace = byte => byte === 0x20 || (byte >= 0x09 && byte <= 0x0d);
  const startOf = position => (position < bytes.length ? charStart[position] : text.length);
  const ranges = [];
  let cursor = 0;
  for (const token of tokens) {
    const piece = [];
    for (const char of token) piece.push(table.get(char));
    while (piece.length && isSpace(piece[0])) piece.shift();
    while (cursor < bytes.length && isSpace(bytes[cursor])) cursor += 1;
    let at = -1;
    if (piece.length && !piece.includes(undefined)) {
      for (let candidate = cursor; candidate <= cursor + 32; candidate++) {
        if (candidate + piece.length > bytes.length) break;
        if (piece.every((byte, k) => bytes[candidate + k] === byte)) {
          at = candidate;
          break;
        }
      }
    }
    if (at < 0) {
      ranges.push({ start: startOf(cursor), end: startOf(cursor) });
      continue;
    }
    const last = at + piece.length - 1;
    ranges.push({ start: charStart[at], end: charEnd[last] });
    cursor = last + 1;
  }
  return ranges;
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
 * @param {'wordpiece'|'sentencepiece'|'bytelevel'} [options.style] - From {@link markerStyle}
 * @returns {Array<{start: number, end: number}>} One range per token; `start === end` when not placed
 */
export function alignTokens(text, tokens, { unknownToken = '[UNK]', style } = {}) {
  if (style === 'bytelevel') return alignByteLevel(text, tokens);
  const { folded, origin, originEnd } = foldWithOrigin(text);
  const startOf = position => (position < origin.length ? origin[position] : text.length);
  // The exclusive end in the text of folded characters before `position`.
  const range = (from, to) =>
    to > from
      ? { start: startOf(from), end: originEnd[to - 1] }
      : { start: startOf(from), end: startOf(from) };
  const ranges = [];
  let cursor = 0;
  for (const token of tokens) {
    while (cursor < folded.length && SPACE.test(folded[cursor])) cursor += 1;
    const piece = token === unknownToken ? '' : fold(token.replace(WORD_MARKERS, ''));
    if (!piece) {
      if (token === unknownToken) {
        let stop = cursor;
        while (stop < folded.length && !SPACE.test(folded[stop])) stop += 1;
        ranges.push(range(cursor, stop));
        cursor = stop;
      } else {
        ranges.push(range(cursor, cursor));
      }
      continue;
    }
    let at = folded.startsWith(piece, cursor) ? cursor : folded.indexOf(piece, cursor);
    // Never jump far ahead for a short piece: it would swallow the tokens between.
    if (at < 0 || at - cursor > 32) {
      ranges.push(range(cursor, cursor));
      continue;
    }
    const end = at + piece.length;
    ranges.push(range(at, end));
    cursor = end;
  }
  return ranges;
}
