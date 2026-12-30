// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A second look at how the pages are read, by somebody who sees them: what is
 * right loses our doubts, what can be corrected is corrected and looked at
 * once more, and everything else goes to a person.
 *
 * @module services/documents/accessibility/engine/reviewPlan
 */
import { applyReview } from './applyReview.js';
import { normalizePlan } from './normalizePlan.js';
import { blocksOf, describeBlocks, marksOf, needsLook } from './reviewBlocks.js';

/** Doubts of our own that a look at the page can settle. */
const DOUBTS = new Set(['unsure-order', 'unsure-table']);
const REASONS = {
  order: 'unsure-order',
  headings: 'unsure-order',
  lists: 'unsure-order',
  tables: 'unsure-table',
  paragraphs: 'unsure-order',
  letters: 'unreadable-text',
  pictures: 'picture-text'
};
const CORRECTIONS = ['order', 'roles', 'join', 'split', 'tables', 'newTables'];
/** What nobody has to see again once it is corrected. */
const SMALL = new Set(['headings', 'lists', 'paragraphs']);
/** What a wish to silence something can mean that has to be read. */
const OF_SILENCE = new Set([...SMALL, 'order']);

const listOf = value => (Array.isArray(value) ? value : []);
const hasCorrections = answer => CORRECTIONS.some(name => answer[name]?.length);
const isRight = answer =>
  answer.verdict === 'right' &&
  !answer.problems.length &&
  !hasCorrections(answer) &&
  !answer.isPictureMissing;

/**
 * Words to compare: hyphens, quotation marks and capitals look different in other fonts and at the
 * end of a line. A point or comma between digits counts.
 */
const wordsIn = text =>
  String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replace(/[\p{Cf}\p{Cc}\p{Pd}]/gu, sign => (/\s/.test(sign) ? ' ' : ''))
    .replace(/(?<!\d)[.,:]|[.,:](?!\d)|(?![.,:§%&])\p{P}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** So many letters are no chance: words without spaces are shown to the model cut short. */
const LONG = 12;

/** Somebody read another word on the picture: only counts when the block has the one named wrong. */
function isMisread({ blocks }, { id, word, right }) {
  const block = blocks.find(({ number }) => number === id);
  const [wrong, seen] = [word, right].map(wordsIn);
  if (!block || !wrong || !seen || wrong === seen) return false;
  // The words beside it are no misreading: they can stand in another block.
  if (seen.startsWith(`${wrong} `) || seen.endsWith(` ${wrong}`)) return false;
  const text = wordsIn(block.text);
  const isPart = char => char !== undefined && /[\p{L}\p{N}]/u.test(char);
  if (wrong.length >= LONG) return text.includes(wrong);
  for (let at = text.indexOf(wrong); at >= 0; at = text.indexOf(wrong, at + 1)) {
    const isWhole =
      !(isPart(wrong[0]) && isPart(text[at - 1])) &&
      !(isPart(wrong.at(-1)) && isPart(text[at + wrong.length]));
    if (isWhole) return true;
  }
  return false;
}

/** An answer without what cannot be: letters count as wrong only with a word to show for it. */
function checked(view, answer) {
  const isKnown = problem => problem !== 'letters' && Object.hasOwn(REASONS, problem);
  const isWrong = listOf(answer.misread).some(entry => entry && isMisread(view, entry));
  const order = listOf(answer.order);
  const isAsItIs = order.every(
    (number, at) => number <= view.blocks.length && (!at || number > order[at - 1])
  );
  return {
    ...answer,
    problems: [...listOf(answer.problems).filter(isKnown), ...(isWrong ? ['letters'] : [])],
    order: isAsItIs ? [] : order
  };
}

/** Everything an answer finds wrong, by its words and by its corrections. */
function concernsOf({ blocks }, answer) {
  const concerns = new Set(answer.problems);
  const isTable = id => blocks.some(({ number, rows }) => number === id && rows);
  const joins = listOf(answer.join).map(listOf);
  if (answer.tables?.length || answer.newTables?.length || joins.flat().some(isTable)) {
    concerns.add('tables');
  }
  if (
    answer.order?.length ||
    joins.some(ids => ids.some((id, at) => at && id !== ids[at - 1] + 1))
  ) {
    concerns.add('order');
  }
  const isRevealed = ({ id, role } = {}) => id > blocks.length && role !== 'Artifact';
  if (answer.isPictureMissing || listOf(answer.roles).some(entry => isRevealed(entry || {}))) {
    concerns.add('pictures');
  }
  return concerns;
}

/** Faults that keep nobody from understanding the page. Letters and pictures are never small. */
const isSmall = answer =>
  answer.verdict === 'wrong' &&
  answer.harm === 'small' &&
  !answer.isPictureMissing &&
  !answer.problems.some(problem => problem === 'letters' || problem === 'pictures');

const isOnly = (concerns, allowed) => [...concerns].every(concern => allowed.has(concern));

/** Why a person has to look at a page, after what was said about it. */
const reasonsOf = answer => [
  ...new Set([
    ...answer.problems.map(problem => REASONS[problem]),
    ...(answer.isPictureMissing ? ['picture-text'] : [])
  ])
];

/** What a corrected structure does not settle. */
const lasting = answer => [
  ...(answer.problems.includes('letters') ? ['unreadable-text'] : []),
  ...(answer.isPictureMissing ? ['picture-text'] : [])
];

/**
 * @param {Object} plan - After `normalizePlan`; changed in place, with the reasons of its pages.
 * @param {Object[]} pages - From `readDocument`.
 * @param {(requests: Array<{ page: number, text: string, marks: Object[] }>, plan: Object) =>
 *   Promise<Map<number, Object>>} reviewPages - The answers by the index of the page. A page
 *   without one stays as it is.
 * @returns {Promise<Object>} How many pages were `skipped`, `confirmed`, `corrected`, `doubted`,
 *   `unfounded`, `small` and `failed`, and how many steps of corrections were `refusals`, by code.
 */
export async function reviewPlan(plan, pages, reviewPages) {
  const stats = {
    skipped: 0,
    confirmed: 0,
    corrected: 0,
    doubted: 0,
    unfounded: 0,
    small: 0,
    failed: 0,
    refusals: {}
  };
  /**
   * Applies what is possible. `isDone`: nothing is left to wish for but to silence something that has
   * to be read.
   */
  const correct = (view, answer) => {
    const { isChanged, refused } = applyReview(plan, pages, view, answer);
    for (const code of refused) stats.refusals[code] = (stats.refusals[code] || 0) + 1;
    return {
      isChanged,
      isDone: refused.every(code => code === 'would-be-silent'),
      isSilenceOnly: !isChanged && refused.length > 0
    };
  };
  const setReasons = (page, change) => {
    const own = plan.pages[page];
    own.reasons = [...new Set(change(own.reasons || []))];
  };
  const hasFields = page =>
    pages[page].annotations.some(({ subtype, isHidden }) => subtype === 'Widget' && !isHidden);
  /**
   * What we doubted ourselves is settled, but only when it is the one doubt about the page: where
   * several things are odd, and in forms, a look overlooks too much.
   */
  const settle = (page, more = []) => {
    const { reasons = [] } = plan.pages[page];
    const isSettled = reasons.length < 2 && reasons.every(reason => DOUBTS.has(reason));
    if (isSettled && !hasFields(page)) {
      plan.pages[page].isConfirmed = true;
      setReasons(page, () => more);
    } else setReasons(page, own => [...own, ...more]);
  };
  /** Nothing new to look at, but only a page that was found right loses what we doubted. */
  const leave = (page, more) => setReasons(page, own => [...own, ...more]);
  const doubt = (page, more) => {
    stats.doubted += 1;
    setReasons(page, reasons => [...reasons, ...(more.length ? more : ['unsure-order'])]);
  };
  const ask = views =>
    reviewPages(
      views.map(view => ({
        page: view.index,
        text: describeBlocks(view),
        marks: marksOf(view)
      })),
      plan
    );

  const views = blocksOf(plan, pages).filter(needsLook);
  stats.skipped = pages.length - views.length;
  if (!views.length) return stats;
  const answers = (await ask(views)) || new Map();
  const changed = new Map();
  for (const view of views) {
    const { index } = view;
    const answer = answers.has(index) && checked(view, answers.get(index));
    if (!answer) {
      stats.failed += 1;
      continue;
    }
    if (isRight(answer)) {
      stats.confirmed += 1;
      settle(index);
      continue;
    }
    const isUnsure = answer.verdict === 'unsure';
    const made = isUnsure ? {} : correct(view, answer);
    if (made.isChanged) {
      changed.set(index, answer);
      continue;
    }
    const concerns = concernsOf(view, answer);
    const isUnfounded =
      !isUnsure &&
      (made.isSilenceOnly && made.isDone ? isOnly(concerns, OF_SILENCE) : !concerns.size);
    // Called wrong, but nothing that is wrong was named: what we doubted stays in doubt.
    if (isUnfounded) stats.unfounded += 1;
    else if (isSmall(answer)) stats.small += 1;
    else doubt(index, reasonsOf(answer));
  }
  if (!changed.size) return stats;

  normalizePlan(plan, pages);
  const again = blocksOf(plan, pages).filter(({ index }) => changed.has(index));
  const second = (await ask(again)) || new Map();
  let isChanged = false;
  for (const view of again) {
    const { index } = view;
    const first = changed.get(index);
    const answer = second.has(index) && checked(view, second.get(index));
    if (answer && isRight(answer)) {
      stats.corrected += 1;
      settle(index, lasting(first));
      continue;
    }
    if (!answer || answer.verdict === 'unsure') {
      doubt(index, [...reasonsOf(answer || first), ...lasting(first)]);
      continue;
    }
    const concerns = concernsOf(view, answer);
    const made = correct(view, answer);
    isChanged ||= made.isChanged;
    const isSettled =
      made.isDone &&
      (hasCorrections(answer)
        ? isOnly(concerns, made.isSilenceOnly ? OF_SILENCE : SMALL)
        : !concerns.size);
    if (isSettled) {
      stats.corrected += 1;
      leave(index, lasting(first));
    } else if (isSmall(answer) && (!made.isChanged || isOnly(concerns, SMALL))) {
      stats.small += 1;
      leave(index, lasting(first));
    }
    // Better, but nobody has seen it.
    else doubt(index, [...reasonsOf(answer), ...lasting(first)]);
  }
  if (isChanged) normalizePlan(plan, pages);
  return stats;
}
