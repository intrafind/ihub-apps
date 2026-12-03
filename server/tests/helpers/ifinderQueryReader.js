// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A reader for the part of iFinder's query syntax a compiled filter may use,
 * written from the IntraFind query grammar, not from the compiler, so the
 * tests can check what iFinder will read: a compiled filter is accepted only
 * when it is exactly one of these forms, and the values come back as iFinder
 * would see them.
 *
 *   filter := "(" clause ( ("OR" | "AND") clause )* ")"
 *   clause := ["-"] TERM ":" ( QUOTED | "[" goop "TO" goop "]" )
 *
 * Tokens follow `core/nlp/lucene-search/os/src/main/java/com/intrafind/queryparser/IntraFindQueryParser.jj`
 * (in /workspace/ifinder): whitespace `:148,152-154`, operator words `:168-170`
 * (a word token wins over TERM at equal length because it is declared first),
 * `-` (`:172-173`, a bare `-` before whitespace is another token), `QUOTED`
 * `:144,149,179`, `TERM` `:145-146,180` (a term followed by `*` or `?` is a
 * prefix or wildcard term, `:182-183`), ranges `:185,212-217`. Escapes are
 * removed as `superDiscardEscapeChar` does (`QueryParserController.java:2816`),
 * including `\uXXXX`.
 *
 * Anything else (a second phrase, a wildcard, `NEAR/`, an unbalanced quote,
 * a nested group) is not a literal filter: `readFilter` throws.
 *
 * @module tests/helpers/ifinderQueryReader
 */

const WHITESPACE = new Set([' ', '\t', '\n', '\r', '\u3000']);

/** Characters that cannot start a term (`_TERM_START_CHAR`, `:145`). */
const NOT_TERM_START = new Set([
  ...WHITESPACE,
  '+',
  '-',
  '!',
  '(',
  ')',
  ':',
  '^',
  '[',
  ']',
  '"',
  '{',
  '}',
  '~',
  '*',
  '?',
  '\\',
  '/',
  '&'
]);

// `||` can start a TERM (`|` is a term character); at equal length the OR token wins.
const WORDS = {
  AND: 'AND',
  UND: 'AND',
  OR: 'OR',
  ODER: 'OR',
  '||': 'OR',
  NOT: 'NOT',
  NICHT: 'NOT'
};

/** Removes escapes as `superDiscardEscapeChar` does. */
export function discardEscapes(input) {
  let output = '';
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char !== '\\') {
      output += char;
      continue;
    }
    if (i + 1 >= input.length) throw new Error('Term can not end with escape character');
    const next = input[++i];
    if (next === 'u') {
      const hex = input.slice(i + 1, i + 5);
      if (!/^[0-9A-Fa-f]{4}$/.test(hex)) throw new Error('Truncated unicode escape sequence');
      output += String.fromCodePoint(Number.parseInt(hex, 16));
      i += 4;
    } else {
      output += next;
    }
  }
  return output;
}

/** Reads a term (with escaped characters) starting at `start`. */
function readTerm(source, start) {
  let i = start;
  const isTermChar = (char, first) =>
    char !== undefined && (!NOT_TERM_START.has(char) || (!first && '-+&'.includes(char)));
  while (i < source.length) {
    const char = source[i];
    if (char === '\\') {
      if (i + 1 >= source.length) throw new Error('Dangling escape');
      i += 2;
    } else if (isTermChar(char, i === start)) {
      i += 1;
    } else break;
  }
  return i;
}

/**
 * The state of one tokenizer pass: the query, the position of the next
 * character, the lexical state (`DEFAULT` or `Range`) and the tokens so far.
 *
 * @typedef {Object} Lexer
 * @property {string} source
 * @property {number} at
 * @property {'DEFAULT'|'Range'} state
 * @property {Array<{kind: string, image: string}>} tokens
 */

/** Adds a token and moves past its image. */
function emit(lexer, kind, image) {
  lexer.tokens.push({ kind, image });
  lexer.at += image.length;
}

/** The token kinds of the single characters that are a token of their own. */
const PUNCTUATION = { '(': 'LPAREN', ')': 'RPAREN', ':': 'COLON' };

/** The prefix operators, as a token when a term follows (`:172-173`). */
const PREFIX_OPERATORS = { '-': 'MINUS', '+': 'PLUS', '!': 'NOT' };

/** The starts of a range, inclusive and exclusive (`:185`). */
const RANGE_STARTS = { '[': 'RANGEIN_START', '{': 'RANGEEX_START' };

/** The ends of a range, inclusive and exclusive (`:212-217`). */
const RANGE_ENDS = { ']': 'RANGEIN_END', '}': 'RANGEEX_END' };

/** Characters that end a token of the Range state. */
const RANGE_GOOP_END = ' ]}';

/** Reads one token of the Range state: an end of the range, `TO` or goop. */
function readRangeToken(lexer) {
  const { source, at } = lexer;
  const char = source[at];
  if (Object.hasOwn(RANGE_ENDS, char)) {
    emit(lexer, RANGE_ENDS[char], char);
    lexer.state = 'DEFAULT';
    return;
  }
  let end = at;
  while (end < source.length && !RANGE_GOOP_END.includes(source[end])) end += 1;
  const image = source.slice(at, end);
  emit(lexer, image === 'TO' ? 'RANGE_TO' : 'RANGE_GOOP', image);
}

/** A quoted phrase up to its unescaped closing quote. */
function readPhrase(lexer) {
  const { source, at } = lexer;
  if (source[at] !== '"') return false;
  let end = at + 1;
  while (end < source.length && source[end] !== '"') {
    end += source[end] === '\\' ? 2 : 1;
  }
  if (end >= source.length) throw new Error('Unterminated phrase');
  emit(lexer, 'QUOTED', source.slice(at, end + 1));
  return true;
}

/** `(`, `)` or `:`. */
function readPunctuation(lexer) {
  const char = lexer.source[lexer.at];
  if (!Object.hasOwn(PUNCTUATION, char)) return false;
  emit(lexer, PUNCTUATION[char], char);
  return true;
}

/** `-`, `+` or `!`: a prefix operator, or a bare operator before whitespace. */
function readPrefixOperator(lexer) {
  const { source, at } = lexer;
  const char = source[at];
  if (!Object.hasOwn(PREFIX_OPERATORS, char)) return false;
  const bare = WHITESPACE.has(source[at + 1]);
  emit(lexer, bare ? 'BAREOPER' : PREFIX_OPERATORS[char], char);
  return true;
}

/** `[` or `{`: the start of a range, which switches to the Range state. */
function readRangeStart(lexer) {
  const char = lexer.source[lexer.at];
  if (!Object.hasOwn(RANGE_STARTS, char)) return false;
  emit(lexer, RANGE_STARTS[char], char);
  lexer.state = 'Range';
  return true;
}

/**
 * A term, an operator word, or a term followed by `*`, `?` or `/` (a prefix,
 * wildcard or regular expression term, read as `OTHER`).
 */
function readTermOrWord(lexer) {
  const { source, at } = lexer;
  const char = source[at];
  if (NOT_TERM_START.has(char) && char !== '\\') return false;
  const end = readTerm(source, at);
  if (source[end] === '*' || source[end] === '?' || source[end] === '/') {
    emit(lexer, 'OTHER', source.slice(at, end + 1));
    return true;
  }
  const image = source.slice(at, end);
  emit(lexer, Object.hasOwn(WORDS, image) ? WORDS[image] : 'TERM', image);
  return true;
}

/** `&&` or `||` written without a term around them. */
function readDoubleOperator(lexer) {
  const pair = lexer.source.slice(lexer.at, lexer.at + 2);
  if (pair !== '&&' && pair !== '||') return false;
  emit(lexer, pair === '&&' ? 'AND' : 'OR', pair);
  return true;
}

/** Any other character, one token of its own. */
function readOther(lexer) {
  emit(lexer, 'OTHER', lexer.source[lexer.at]);
  return true;
}

/** The readers of the DEFAULT state, tried in this order; the first that reads a token wins. */
const DEFAULT_STATE_READERS = [
  readPhrase,
  readPunctuation,
  readPrefixOperator,
  readRangeStart,
  readTermOrWord,
  readDoubleOperator,
  readOther
];

/**
 * Splits a query into tokens of the DEFAULT and Range lexical states.
 *
 * @param {string} source
 * @returns {Array<{kind: string, image: string}>}
 */
export function tokenize(source) {
  /** @type {Lexer} */
  const lexer = { source, at: 0, state: 'DEFAULT', tokens: [] };
  while (lexer.at < source.length) {
    if (WHITESPACE.has(source[lexer.at])) lexer.at += 1;
    else if (lexer.state === 'Range') readRangeToken(lexer);
    else DEFAULT_STATE_READERS.some(read => read(lexer));
  }
  return lexer.tokens;
}

/**
 * Reads one compiled filter back.
 *
 * @param {string} filter
 * @returns {{ connective: 'AND'|'OR'|null, clauses: Array<{ negated: boolean, field: string,
 *   phrase?: string, range?: { from: string|null, to: string|null } }> }}
 * @throws {Error} When the filter is not exactly one literal form.
 */
export function readFilter(filter) {
  const tokens = tokenize(filter);
  let at = 0;
  const expect = kind => {
    const token = tokens[at];
    if (!token || token.kind !== kind) {
      throw new Error(`Expected ${kind} at token ${at}, got ${token ? token.kind : 'end'}`);
    }
    at += 1;
    return token;
  };
  const clause = () => {
    let negated = false;
    if (tokens[at]?.kind === 'MINUS') {
      negated = true;
      at += 1;
    }
    const field = expect('TERM').image;
    expect('COLON');
    if (tokens[at]?.kind === 'QUOTED') {
      const image = expect('QUOTED').image;
      return { negated, field, phrase: discardEscapes(image.slice(1, -1)) };
    }
    expect('RANGEIN_START');
    const from = expect('RANGE_GOOP').image;
    expect('RANGE_TO');
    const to = expect('RANGE_GOOP').image;
    expect('RANGEIN_END');
    return {
      negated,
      field,
      range: { from: from === '*' ? null : from, to: to === '*' ? null : to }
    };
  };

  expect('LPAREN');
  const clauses = [clause()];
  let connective = null;
  while (tokens[at]?.kind === 'AND' || tokens[at]?.kind === 'OR') {
    const kind = tokens[at].kind;
    if (connective && connective !== kind) throw new Error('Mixed AND and OR');
    connective = kind;
    at += 1;
    clauses.push(clause());
  }
  expect('RPAREN');
  if (at !== tokens.length) throw new Error('Tokens after the filter');
  return { connective, clauses };
}

/** The seed of the iFinder property tests: `IFINDER_FILTER_SEED`, or 20261203. */
export const PROPERTY_SEED = Number(process.env.IFINDER_FILTER_SEED ?? 20261203);

/**
 * Runs one case of a property test. A failure names the seed, the stream (one
 * generator of a test), the run and the input, and the command that replays
 * it, so a red CI run can be reproduced without guessing.
 *
 * @param {string} stream - Which generator of the test, e.g. `'values'`.
 * @param {number} run - The case's number within the stream.
 * @param {unknown} input - The generated input, printed as JSON.
 * @param {() => void} check - The assertions of the case.
 * @param {number} [seed=PROPERTY_SEED] - The seed the stream started from.
 * @throws {Error} The check's error, its message prefixed with the replay line.
 *
 * @example
 * property('values', run, values, () => expect(compile(values)).toBeTruthy());
 * // on failure: "Property failed (seed 20261203, stream values, run 17, input [...];
 * //   replay with IFINDER_FILTER_SEED=20261203 node scripts/run-server-tests.js ifinderFilterCompiler)"
 */
export function property(stream, run, input, check, seed = PROPERTY_SEED) {
  try {
    check();
  } catch (error) {
    const testPath = globalThis.expect?.getState?.().testPath;
    const file = testPath
      ? testPath
          .split(/[\\/]/)
          .at(-1)
          .replace(/\.test\.js$/, '')
      : 'ifinder';
    error.message = `Property failed (seed ${seed}, stream ${stream}, run ${run}, input ${JSON.stringify(input)}; replay with IFINDER_FILTER_SEED=${seed} node scripts/run-server-tests.js ${file})\n${error.message}`;
    throw error;
  }
}

/**
 * A small seeded random number generator (mulberry32), so a property test
 * runs the same cases every time and a failure can be replayed.
 *
 * @param {number} seed
 * @returns {() => number} Numbers in [0, 1).
 */
export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pieces hostile values are built from: every character with a meaning in
 * the query syntax, the operator words, the folder separator, control and
 * format characters, lone surrogates, and text in other scripts.
 */
export const HOSTILE_PIECES = Object.freeze([
  '"',
  '\\',
  ':',
  '(',
  ')',
  '*',
  '?',
  ' OR ',
  ' AND ',
  ' NOT ',
  'ODER',
  'UND',
  'NICHT',
  '||',
  '&&',
  '!',
  '-',
  '+',
  '~',
  '^',
  '[',
  ']',
  '{',
  '}',
  '/',
  ' TO ',
  'NEAR/3',
  '*:*',
  String.raw`\u0022`,
  String.raw`\"`,
  '#structured-filter:v1#',
  '\u001F',
  '\u0000',
  '\u007F',
  '\u0085',
  '\u200B',
  '\u202E',
  '\uFEFF',
  '\uD800',
  '\uDC00',
  ' ',
  '\t',
  '\u3000',
  'Verträge',
  'Müller, Jörg',
  '山田',
  '😀',
  'Ω',
  'a',
  'Z',
  '7'
]);

/**
 * A hostile value of 0 to `maxPieces` pieces.
 *
 * @param {() => number} random
 * @param {number} [maxPieces=12]
 * @returns {string}
 */
export function hostileValue(random, maxPieces = 12) {
  const count = Math.floor(random() * (maxPieces + 1));
  let value = '';
  for (let i = 0; i < count; i++) {
    value += HOSTILE_PIECES[Math.floor(random() * HOSTILE_PIECES.length)];
  }
  return value;
}
