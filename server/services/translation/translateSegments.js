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
 * Group texts that stand together. A new slide starts a new group once the
 * current one is half full, so a slide is rarely split.
 *
 * @param {Array<{ source: string, slide?: number }>} items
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
    const newSlide = group.length > 0 && item.slide !== group.at(-1).slide;
    const halfFull = group.length >= maxTexts / 2 || tokens >= MAX_TOKENS / 2;
    if (group.length && (full || (newSlide && halfFull))) {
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
async function runInParallel(items, task) {
  const queue = [...items];
  let failed = false;
  const work = async () => {
    while (queue.length && !failed) {
      try {
        await task(queue.shift());
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_CALLS }, work));
}

/**
 * @typedef {Object} TranslationResult
 * @property {Map<number, string>} translations - By segment id; no entry for an untranslated text.
 * @property {Array<{ id: number, slide: number, code: string }>} findings
 *   `untranslated`: the original stayed. `formattingLost`: translated, but bold, colours and
 *   links inside the text are gone. The rest: see `warningsOf`.
 */

/**
 * @param {Array<{ id: number, slide: number, source: string }>} segments
 * @param {Object} options
 * @param {string} options.targetLanguage - Language tag, such as `de`.
 * @param {string} [options.sourceLanguage]
 * @param {string} [options.styleNote]
 * @param {(request: { messages: Object[], sourceTokens: number }) => Promise<string>} options.complete
 *   One call to the model: messages in, the answer's text out. It throws when
 *   the work has to stop (no quota, blocked, stopped by the person).
 * @param {(progress: { done: number, total: number }) => void} [options.onProgress] - Counts texts.
 * @returns {Promise<TranslationResult>}
 */
export async function translateSegments(
  segments,
  { targetLanguage, sourceLanguage, styleNote, complete, onProgress = () => {} }
) {
  // The same words get the same translation, and are paid for once.
  const items = [];
  const bySource = new Map();
  segments.forEach((segment, index) => {
    const known = bySource.get(segment.source);
    if (known) known.ids.push(segment);
    else {
      const item = { source: segment.source, slide: segment.slide, index, ids: [segment] };
      bySource.set(segment.source, item);
      items.push(item);
    }
  });

  const contextOf = (from, to) =>
    segments
      .slice(Math.max(0, from), Math.max(0, to))
      .map(segment => plainText(segment.source).slice(0, CONTEXT_CHARS))
      .join('\n');

  /** Ask for every item once. Sets `target` on those that came back right. */
  async function ask(pending, maxTexts, onDone = () => {}) {
    await runInParallel(groupTexts(pending, maxTexts), async group => {
      const texts = group.map(item => item.source);
      const messages = buildTranslationMessages({
        texts,
        before: contextOf(group[0].index - CONTEXT_TEXTS, group[0].index),
        after: contextOf(group.at(-1).index + 1, group.at(-1).index + 1 + CONTEXT_TEXTS),
        targetLanguage,
        sourceLanguage,
        styleNote
      });
      const sourceTokens = estimateTokens(texts.join('\n'));
      const answers = parseTranslations(await complete({ messages, sourceTokens }), texts.length);
      group.forEach((item, position) => {
        if (rejectionOf(item.source, answers[position]) === null) item.target = answers[position];
      });
      onDone(group);
    });
  }
  const openOf = list => list.filter(item => item.target === undefined);

  let done = 0;
  onProgress({ done, total: segments.length });
  await ask(items, MAX_TEXTS, group => {
    done += group.reduce((sum, item) => sum + item.ids.length, 0);
    onProgress({ done, total: segments.length });
  });
  for (let round = 0; round < REPAIR_ROUNDS && openOf(items).length; round += 1) {
    await ask(openOf(items), MAX_TEXTS_REPAIR);
  }

  // Last try, without formatting: only the words between the breaks and
  // fields, which stay where they are.
  const plain = openOf(items).map(item => ({
    item,
    pieces: item.source.split(/(<x\d+\/>)/).map(text => {
      const words = /^<x\d+\/>$/.test(text) ? text : text.replace(/<\/?g\d+>/g, '');
      const source = words.trim();
      const lead = words.slice(0, words.length - words.trimStart().length);
      const tail = source ? words.slice(words.trimEnd().length) : '';
      const isText = LETTERS.test(source) && !/^<x\d+\/>$/.test(source);
      return { lead, source, tail, slide: item.slide, index: item.index, isText };
    })
  }));
  const plainTexts = plain.flatMap(({ pieces }) => pieces.filter(piece => piece.isText));
  if (plainTexts.length) await ask(plainTexts, MAX_TEXTS_REPAIR);
  for (const { item, pieces } of plain) {
    if (pieces.some(piece => piece.isText && piece.target === undefined)) continue;
    item.target = pieces
      .map(({ lead, source, target, tail }) => lead + (target ?? source) + tail)
      .join('');
    item.formattingLost = /<g\d+>/.test(item.source);
  }

  const translations = new Map();
  const findings = [];
  for (const item of items) {
    const codes =
      item.target === undefined ? ['untranslated'] : warningsOf(item.source, item.target);
    if (item.formattingLost) codes.unshift('formattingLost');
    for (const { id, slide } of item.ids) {
      if (item.target !== undefined) translations.set(id, item.target);
      for (const code of codes) findings.push({ id, slide, code });
    }
  }
  findings.sort((a, b) => a.id - b.id);
  return { translations, findings };
}
