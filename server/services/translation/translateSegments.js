// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Translate the texts of a document with a model: grouped, checked, and asked
 * again where an answer cannot be used.
 *
 * A text that never comes back right keeps its original words and is reported.
 * It is never guessed.
 *
 * @module services/translation/translateSegments
 */
import { estimateTokens } from '../../../shared/tokenEstimator.js';
import { plainText } from '../../../shared/documentTranslation/markers.js';
import { rejectionOf, warningsOf } from './checks.js';
import { buildTranslationMessages, parseTranslations } from './protocol.js';

/** Texts per call. More makes models drop some. */
const MAX_TEXTS = 40;
const MAX_TOKENS = 1500;
/** Smaller groups when asking again. */
const MAX_TEXTS_REPAIR = 10;
/** How often a text that came back wrong is asked for again. */
const REPAIR_ROUNDS = 2;
const PARALLEL_CALLS = 2;
/** Neighbouring texts sent along for the meaning. */
const CONTEXT_TEXTS = 3;
const CONTEXT_CHARS = 400;

const LETTERS = /\p{L}/u;

/**
 * Group texts that stand together. A new part of the file starts a new group once the
 * current one is half full, so a part is rarely split.
 *
 * @param {Array<{ source: string, part?: number }>} items
 * @param {number} [maxTexts]
 * @returns {Array<Array>}
 */
export function groupTexts(items, maxTexts = MAX_TEXTS) {
  const groups = [];
  let group = [];
  let tokens = 0;
  for (const item of items) {
    const size = estimateTokens(item.source);
    const full = group.length >= maxTexts || tokens + size > MAX_TOKENS;
    const newPart = group.length > 0 && item.part !== group.at(-1).part;
    const halfFull = group.length >= maxTexts / 2 || tokens >= MAX_TOKENS / 2;
    if (group.length && (full || (newPart && halfFull))) {
      groups.push(group);
      group = [];
      tokens = 0;
    }
    group.push(item);
    tokens += size;
  }
  if (group.length) groups.push(group);
  return groups;
}

/** Run a task per item, a few at a time. The first error stops the rest. */
async function runInParallel(items, parallelCalls, task) {
  const queue = [...items];
  const errors = [];
  const stop = { now: false };
  const work = async () => {
    while (queue.length && !stop.now) {
      try {
        await task(queue.shift(), stop);
      } catch (error) {
        stop.now = true;
        errors.push(error);
      }
    }
  };
  // Calls that already run end first, so that their usage is recorded.
  await Promise.all(Array.from({ length: parallelCalls }, work));
  if (errors.length) throw errors[0];
}

/** One item per distinct text: the same words get the same translation, and are paid for once. */
function distinctTexts(segments) {
  const bySource = new Map();
  segments.forEach((segment, index) => {
    const known = bySource.get(segment.source);
    if (known) known.segments.push(segment);
    else {
      const { source, part } = segment;
      bySource.set(source, { source, part, index, segments: [segment] });
    }
  });
  return [...bySource.values()];
}

/**
 * A text for the last try, without formatting: only the words between the
 * breaks and fields, which stay where they are.
 */
function plainPiecesOf({ source, part, index }) {
  return source.split(/(<x\d+\/>)/).map(piece => {
    const isMarker = /^<x\d+\/>$/.test(piece);
    const words = isMarker ? piece : piece.replace(/<\/?g\d+>/g, '');
    const text = words.trim();
    return {
      source: text,
      lead: words.slice(0, words.length - words.trimStart().length),
      tail: text ? words.slice(words.trimEnd().length) : '',
      part,
      index,
      isText: !isMarker && LETTERS.test(text)
    };
  });
}

function joinPieces(item, pieces) {
  if (pieces.some(piece => piece.isText && piece.target === undefined)) return;
  item.target = pieces
    .map(({ lead, source, target, tail }) => lead + (target ?? source) + tail)
    .join('');
  item.formattingLost = /<g\d+>/.test(item.source);
}

function codesOf({ source, target, formattingLost }) {
  if (target === undefined) return ['untranslated'];
  return [...(formattingLost ? ['formattingLost'] : []), ...warningsOf(source, target)];
}

/** The result per segment. */
function collect(items) {
  const translations = new Map();
  const findings = [];
  for (const item of items) {
    const codes = codesOf(item);
    for (const { id, part } of item.segments) {
      if (item.target !== undefined) translations.set(id, item.target);
      findings.push(...codes.map(code => ({ id, part, code })));
    }
  }
  findings.sort((a, b) => a.id - b.id);
  return { translations, findings };
}

/**
 * @typedef {Object} TranslationResult
 * @property {Map<number, string>} translations - By segment id; no entry for an untranslated text.
 * @property {Array<{ id: number, part: number, code: string }>} findings
 *   `untranslated`: the original stayed. `formattingLost`: translated, but bold, colours and
 *   links inside the text are gone. The rest: see `warningsOf`.
 */

/**
 * @param {Array<{ id: number, part: number, source: string }>} segments
 * @param {Object} options
 * @param {string} [options.format] - A key of `TRANSLATION_FORMATS`.
 * @param {string} options.targetLanguage - Language tag, such as `de`.
 * @param {string} [options.sourceLanguage]
 * @param {string} [options.styleNote]
 * @param {(request: { messages: Object[], sourceTokens: number }) => Promise<string>} options.complete
 *   One call to the model: messages in, the answer's text out. It throws when
 *   the work has to stop (no quota, blocked, stopped by the person).
 * @param {(progress: { done: number, total: number }) => void} [options.onProgress] - Counts texts.
 * @param {number} [options.parallelCalls]
 * @param {Map<string, string>} [options.known] - Translations by source text from an earlier run that
 *   was interrupted; they are not asked for again.
 * @param {(translated: Array<[string, string]>) => Promise<void>} [options.onTranslated] - New ones,
 *   to be saved for such a case.
 * @returns {Promise<TranslationResult>}
 */
export async function translateSegments(
  segments,
  {
    format,
    targetLanguage,
    sourceLanguage,
    styleNote,
    complete,
    parallelCalls = PARALLEL_CALLS,
    known = new Map(),
    onTranslated = async () => {},
    onProgress = () => {}
  }
) {
  const items = distinctTexts(segments);
  for (const item of items) item.target = known.get(item.source);

  const contextOf = (from, to) =>
    segments
      .slice(Math.max(0, from), Math.max(0, to))
      .map(segment => plainText(segment.source).slice(0, CONTEXT_CHARS))
      .join('\n');

  /** Ask for every item once. Sets `target` on those that came back right. */
  async function askGroup(group, stop) {
    if (stop.now) return;
    const texts = group.map(item => item.source);
    const messages = buildTranslationMessages({
      texts,
      format,
      before: contextOf(group[0].index - CONTEXT_TEXTS, group[0].index),
      after: contextOf(group.at(-1).index + 1, group.at(-1).index + 1 + CONTEXT_TEXTS),
      targetLanguage,
      sourceLanguage,
      styleNote
    });
    const sourceTokens = estimateTokens(texts.join('\n'));
    let answer;
    try {
      answer = await complete({ messages, sourceTokens });
    } catch (error) {
      if (error.code !== 'CONTEXT_WINDOW_EXCEEDED') {
        // At once: another group can go on before the error has reached the caller.
        stop.now = true;
        throw error;
      }
      // One text that is too long for the model stays as it is; the others go on.
      if (group.length === 1) return;
      const half = Math.ceil(group.length / 2);
      await askGroup(group.slice(0, half), stop);
      await askGroup(group.slice(half), stop);
      return;
    }
    const answers = parseTranslations(answer, texts.length);
    group.forEach((item, position) => {
      if (rejectionOf(item.source, answers[position]) === null) item.target = answers[position];
    });
  }

  /** The same for many, in groups. */
  async function ask(pending, maxTexts, onDone = () => {}) {
    await runInParallel(groupTexts(pending, maxTexts), parallelCalls, async (group, stop) => {
      await askGroup(group, stop);
      const translated = group.filter(item => item.segments && item.target !== undefined);
      if (translated.length) {
        await onTranslated(translated.map(({ source, target }) => [source, target]));
      }
      onDone(group);
    });
  }
  const openOf = list => list.filter(item => item.target === undefined);

  const countOf = list => list.reduce((sum, item) => sum + item.segments.length, 0);
  let done = segments.length - countOf(openOf(items));
  onProgress({ done, total: segments.length });
  await ask(openOf(items), MAX_TEXTS, group => {
    done += countOf(group);
    onProgress({ done, total: segments.length });
  });
  for (let round = 0; round < REPAIR_ROUNDS && openOf(items).length; round += 1) {
    await ask(openOf(items), MAX_TEXTS_REPAIR);
  }

  const plain = openOf(items).map(item => ({ item, pieces: plainPiecesOf(item) }));
  const plainTexts = plain.flatMap(({ pieces }) => pieces.filter(piece => piece.isText));
  if (plainTexts.length) await ask(plainTexts, MAX_TEXTS_REPAIR);
  for (const { item, pieces } of plain) joinPieces(item, pieces);

  return collect(items);
}
