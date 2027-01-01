// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What people decided about a result. The browser sends the whole review; the server keeps who
 * decided what and when, and carries decisions over to the result of a new run.
 *
 * The meaning of a review is the one of the page (`client/src/features/investigation/logic.js`).
 *
 * @module services/investigation/review
 */
import { z } from 'zod';
import { INVESTIGATION_REVIEW_LIMITS as LIMITS } from '../../../shared/investigationReview.js';

const text = max => z.string().max(max);
const id = z.string().min(1).max(100);

export const reviewSchema = z.object({
  sentences: z
    .record(
      id,
      z
        .object({
          state: z.enum(['kept', 'edited', 'removed']),
          text: text(LIMITS.sentence).optional()
        })
        .refine(entry => entry.state !== 'edited' || entry.text?.trim(), {
          message: 'An edited sentence needs its text'
        })
    )
    .default({}),
  added: z
    .array(
      z.object({
        id,
        sectionId: id,
        afterId: id.nullable().optional(),
        text: text(LIMITS.sentence).min(1),
        author: z.literal('human').default('human')
      })
    )
    .max(5000)
    .default([]),
  conflicts: z
    .record(
      id,
      z.object({
        // Null: the person took the decision back, and their explanation is kept.
        state: z.enum(['open', 'explained', 'notAConflict']).nullable(),
        note: text(LIMITS.note).optional()
      })
    )
    .default({}),
  conclusion: z
    .object({
      text: text(LIMITS.conclusion).default(''),
      decision: z.enum(['yes', 'no']).optional()
    })
    .default({ text: '' })
});

export const emptyReview = () => reviewSchema.parse({});

/** What is stored before anybody decided anything. */
export const newReviewFile = () => ({
  revision: 0,
  review: { ...emptyReview(), checkedAt: null },
  /** Who made each decision that holds now, by `<type>:<id>`. */
  decisions: {},
  /** Every decision in its order. */
  history: []
});

export const systemSentences = result =>
  (result?.report?.sections || []).filter(({ human }) => !human).flatMap(s => s.sentences || []);

/**
 * A conflict a person marked as none takes its sentence out of the report, unless the sentence
 * itself was decided on.
 *
 * @returns {'kept'|'edited'|'removed'|null}
 */
export function sentenceState(sentence, review) {
  const own = review.sentences[sentence.id]?.state;
  if (own) return own;
  return sentence.conflict && review.conflicts[sentence.conflict]?.state === 'notAConflict'
    ? 'removed'
    : null;
}

export function reviewProgress(result, review) {
  const all = systemSentences(result);
  return { done: all.filter(s => sentenceState(s, review)).length, total: all.length };
}

/** The sentences of a section in reading order, those of the system and those of people. */
export function sectionLines(section, review) {
  const own = review.added.filter(line => line.sectionId === section.id);
  const behind = new Map();
  for (const line of own) {
    const anchor = line.afterId ?? null;
    if (!behind.has(anchor)) behind.set(anchor, []);
    behind.get(anchor).push(line);
  }
  const placed = new Set();
  // Without recursion: a person may write thousands of sentences, each behind the last one.
  const after = anchor => {
    const found = [];
    const open = [...(behind.get(anchor) || [])].reverse();
    while (open.length) {
      const line = open.pop();
      if (placed.has(line.id)) continue;
      placed.add(line.id);
      found.push({ ...line, human: true });
      open.push(...[...(behind.get(line.id) || [])].reverse());
    }
    return found;
  };
  const lines = (section.sentences || []).flatMap(sentence => [sentence, ...after(sentence.id)]);
  const atEnd = after(null);
  // Written after a sentence that no longer exists: never lose what a person wrote.
  const rest = own.filter(line => !placed.has(line.id)).map(line => ({ ...line, human: true }));
  return [...lines, ...atEnd, ...rest];
}

/** Every decision of a review as `<type>:<id>` with its content. */
function decisionsOf(review) {
  const { conclusion } = review;
  return new Map([
    ...Object.entries(review.sentences).map(([key, value]) => [`sentence:${key}`, value]),
    ...review.added.map(value => [`added:${value.id}`, { state: 'added', ...value }]),
    ...Object.entries(review.conflicts).map(([key, value]) => [`conflict:${key}`, value]),
    ...(conclusion.text.trim() || conclusion.decision
      ? [['conclusion:conclusion', { state: 'written', ...conclusion }]]
      : [])
  ]);
}

/**
 * The next stored review after a person sent theirs.
 *
 * @param {Object} stored - See {@link newReviewFile}
 * @param {Object} review - Parsed with {@link reviewSchema}
 * @param {{ by: { id: string, name: string }, at: string, result: Object }} context
 */
export function recordReview(stored, review, { by, at, result }) {
  const before = decisionsOf(stored.review);
  const now = decisionsOf(review);
  const decisions = {};
  const history = [...stored.history];
  const note = (key, state) => {
    const last = history.at(-1);
    // Typing saves often: one entry per person and place, with the last time.
    if (last?.key === key && last.state === state && last.by?.id === by.id) last.at = at;
    else history.push({ key, state, by, at });
  };
  for (const [key, value] of now) {
    const isSame = JSON.stringify(before.get(key)) === JSON.stringify(value);
    if (isSame && stored.decisions[key]) decisions[key] = stored.decisions[key];
    else {
      decisions[key] = { by, at };
      note(key, value.state ?? 'withdrawn');
    }
  }
  for (const key of before.keys()) if (!now.has(key)) note(key, 'withdrawn');
  return {
    revision: stored.revision + 1,
    review: { ...review, checkedAt: checkedAt(result, review, stored.review.checkedAt, at) },
    decisions,
    history
  };
}

/** When the last sentence was checked; null while one is not. */
function checkedAt(result, review, before, now) {
  const { done, total } = reviewProgress(result, review);
  return total > 0 && done === total ? before || now : null;
}

const placeOf = ({ docId, page, quote }) => `${docId}:${page}:${quote}`;
const sentenceKey = ({ text: words, sources = [] }) =>
  JSON.stringify([words, sources.map(placeOf).sort()]);
const conflictKey = ({ kind, sides }) =>
  JSON.stringify([kind, sides.map(side => placeOf(side.source)).sort()]);

/** Old id → new id of what is the same in both lists. */
function sameIn(before, after, keyOf) {
  const free = Map.groupBy(after, keyOf);
  const ids = new Map();
  for (const entry of before) {
    const twin = free.get(keyOf(entry))?.shift();
    if (twin) ids.set(entry.id, twin.id);
  }
  return ids;
}

/**
 * The review for the result of a new run. Ids are numbers given anew by each run, so a decision
 * holds only for a sentence with the same words and sources, and a conflict between the same
 * passages. What a person wrote stays, whatever became of the sentence it belonged to.
 */
export function carryReview(stored, before, after, { runId, at }) {
  const { review, decisions } = stored;
  const sentenceIds = sameIn(systemSentences(before), systemSentences(after), sentenceKey);
  const conflictIds = sameIn(before.contradictions, after.contradictions, conflictKey);
  const kept = {};
  const keep = (from, to) => {
    if (decisions[from]) kept[to] = decisions[from];
  };
  const next = { ...emptyReview(), conclusion: review.conclusion };
  keep('conclusion:conclusion', 'conclusion:conclusion');
  const sectionOf = new Map(
    before.report.sections.flatMap(({ id: section, sentences }) =>
      sentences.map(sentence => [sentence.id, section])
    )
  );
  for (const [old, value] of Object.entries(review.sentences)) {
    const twin = sentenceIds.get(old);
    if (twin) {
      next.sentences[twin] = value;
      keep(`sentence:${old}`, `sentence:${twin}`);
    } else if (value.state === 'edited' && sectionOf.has(old)) {
      const line = {
        id: `${runId}-${old}`.slice(-100),
        sectionId: sectionOf.get(old),
        afterId: null,
        text: value.text,
        author: 'human'
      };
      next.added.push(line);
      keep(`sentence:${old}`, `added:${line.id}`);
    }
  }
  const addedIds = new Set(review.added.map(({ id: own }) => own));
  for (const line of review.added) {
    const { afterId } = line;
    next.added.push({
      ...line,
      afterId: addedIds.has(afterId) ? afterId : (sentenceIds.get(afterId) ?? null)
    });
    keep(`added:${line.id}`, `added:${line.id}`);
  }
  for (const [old, value] of Object.entries(review.conflicts)) {
    const twin = conflictIds.get(old);
    if (!twin) continue;
    next.conflicts[twin] = value;
    keep(`conflict:${old}`, `conflict:${twin}`);
  }
  return {
    revision: stored.revision + 1,
    review: { ...next, checkedAt: checkedAt(after, next, review.checkedAt, at) },
    decisions: kept,
    history: [...stored.history, { key: `run:${runId}`, state: 'newResult', by: null, at }]
  };
}
