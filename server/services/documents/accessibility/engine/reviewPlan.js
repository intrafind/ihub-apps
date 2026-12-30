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

const hasCorrections = answer => CORRECTIONS.some(name => answer[name]?.length);
const isRight = answer =>
  answer.verdict === 'right' &&
  !answer.problems?.length &&
  !hasCorrections(answer) &&
  !answer.misread?.length &&
  !answer.isPictureMissing;

/** Why a person has to look at a page, after what was said about it. */
function reasonsOf(answer) {
  const reasons = new Set((answer.problems || []).map(problem => REASONS[problem]).filter(Boolean));
  if (answer.misread?.length) reasons.add('unreadable-text');
  if (answer.isPictureMissing) reasons.add('picture-text');
  return reasons;
}

/** What a corrected structure does not settle. */
const lasting = answer =>
  [...reasonsOf(answer)].filter(
    reason => reason === 'unreadable-text' || (reason === 'picture-text' && answer.isPictureMissing)
  );

/**
 * @param {Object} plan - After `normalizePlan`; changed in place, with the reasons of its pages.
 * @param {Object[]} pages - From `readDocument`.
 * @param {(requests: Array<{ page: number, text: string, marks: Object[] }>, plan: Object) =>
 *   Promise<Map<number, Object>>} reviewPages - The answers by the index of the page. A page
 *   without one stays as it is.
 * @returns {Promise<Object>} How many pages were `skipped`, `confirmed`, `corrected`, `doubted`
 *   and `failed`, and how many steps of corrections were `refusals`, by code.
 */
export async function reviewPlan(plan, pages, reviewPages) {
  const stats = { skipped: 0, confirmed: 0, corrected: 0, doubted: 0, failed: 0, refusals: {} };
  const correct = (view, answer) => {
    const { isChanged, refused } = applyReview(plan, pages, view, answer);
    for (const code of refused) stats.refusals[code] = (stats.refusals[code] || 0) + 1;
    return isChanged;
  };
  const setReasons = (page, change) => {
    const own = plan.pages[page];
    own.reasons = [...new Set(change(own.reasons || []))];
  };
  const settle = (page, more = []) =>
    setReasons(page, reasons => [...reasons.filter(reason => !DOUBTS.has(reason)), ...more]);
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
    const answer = answers.get(index);
    if (!answer) stats.failed += 1;
    else if (isRight(answer)) {
      stats.confirmed += 1;
      settle(index);
    } else if (answer.verdict !== 'unsure' && correct(view, answer)) {
      changed.set(index, answer);
    } else doubt(index, [...reasonsOf(answer)]);
  }
  if (!changed.size) return stats;

  normalizePlan(plan, pages);
  const again = blocksOf(plan, pages).filter(({ index }) => changed.has(index));
  const second = (await ask(again)) || new Map();
  let isChanged = false;
  for (const view of again) {
    const { index } = view;
    const [first, answer] = [changed.get(index), second.get(index)];
    if (answer && isRight(answer)) {
      stats.corrected += 1;
      settle(index, lasting(first));
      continue;
    }
    // Better, but nobody has seen it: the page goes to a person in any case.
    if (answer) isChanged = correct(view, answer) || isChanged;
    doubt(index, [...reasonsOf(answer || first), ...lasting(first)]);
  }
  if (isChanged) normalizePlan(plan, pages);
  return stats;
}
