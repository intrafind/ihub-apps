// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A second look at how the pages are read, by somebody who sees them: what is
 * right loses our doubts, what can be corrected is corrected and looked at
 * once more, and everything else goes to a person.
 *
 * @module services/documents/accessibility/engine/reviewPlan
 */
import { adviceOf, applyReview, continueTable, whyApart } from './applyReview.js';
import { hasDrawnBlanks } from './drawnBlanks.js';
import { isLessMelted, isLessTorn } from './meltedCells.js';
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
/** What can be asked about a page, and the reason that stays when nobody answers it. */
const ASKED = {
  order: 'unsure-order',
  tables: 'unsure-table',
  pictures: 'picture-text',
  fields: 'form-label'
};
/** A single field can hardly be apart from its question without somebody noticing. */
const FEW_FIELDS = 2;
/** Its words were recognised. Only asked when the recognition itself was sure of them. */
const SCAN = 'read-from-scan';
const UNSURE_SCAN = new Set(['unsure-numbers', 'unreadable-text', 'silent-text']);
const CORRECTIONS = [
  'order',
  'roles',
  'join',
  'split',
  'tables',
  'newTables',
  'layTables',
  'charts'
];
/** Tables that were laid again are at least better than before, as far as code can tell. */
const isLaidBetter = (old, now) => isLessMelted(old, now) || isLessTorn(old, now);
/** What nobody has to see again once it is corrected. */
const SMALL = new Set(['headings', 'lists', 'paragraphs']);
/** What a wish to silence something can mean that has to be read. */
const OF_SILENCE = new Set([...SMALL, 'order']);

/** A picture with so many words or numbers in it is a chart, a map or a diagram. */
const LABELS = 3;

const isHead = role => /^H[1-6]$/.test(role);
const listOf = value => (Array.isArray(value) ? value : []);
const hasCorrections = answer =>
  answer.isTableContinued === true || CORRECTIONS.some(name => answer[name]?.length);
/** Called harmful, whatever else is said: this never passes without a person. */
const isMisleading = ({ harm }) => harm === 'misleads';
const isRight = answer =>
  answer.verdict === 'right' &&
  !isMisleading(answer) &&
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

/** So many spaces too much or missing are hardly heard. A whole line without them is. */
const FEW_SPACES = 2;
/** Nobody can mend them either. Between digits a space can part a number: `1 1 3 4`. */
const isSpacedOnly = (wrong, seen) => {
  const [one, other] = [wrong, seen].map(text => text.replace(/(?<!\d) | (?!\d)/g, ''));
  const spaces = [wrong, seen].map(text => text.split(' ').length);
  return one === other && Math.abs(spaces[0] - spaces[1]) <= FEW_SPACES;
};

/** So many letters are no chance: words without spaces are shown to the model cut short. */
const LONG = 12;

/** Somebody read another word on the picture: only counts when the block has the one named wrong. */
function isMisread({ blocks }, { id, word, right }) {
  const block = blocks.find(({ number }) => number === id);
  const [wrong, seen] = [word, right].map(wordsIn);
  if (!block || !wrong || !seen || isSpacedOnly(wrong, seen)) return false;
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

/** What says that a heading is none. */
const AGAINST_HEADINGS = ['headings', 'lists', 'paragraphs'];

/**
 * An answer that moves blocks and finds nothing wrong with the headings leaves them headings: roles
 * that come along with a new order are a slip.
 */
function keepHeadings({ blocks }, answer) {
  const isMoving = listOf(answer.order).length > 0 || listOf(answer.problems).includes('order');
  if (!isMoving || listOf(answer.problems).some(problem => AGAINST_HEADINGS.includes(problem)))
    return answer;
  const heads = new Set(blocks.flatMap(({ number, role }) => (isHead(role) ? [number] : [])));
  const isKept = entry => !heads.has(entry?.id) || isHead(entry.role) || entry.role === 'Artifact';
  // A heading cut in two may be joined, but goes into no text.
  const isAlike = ids => ids.every(id => heads.has(id)) || !ids.some(id => heads.has(id));
  return {
    ...answer,
    roles: listOf(answer.roles).filter(isKept),
    join: listOf(answer.join).filter(ids => isAlike(listOf(ids)))
  };
}

/** An answer without what cannot be: letters count as wrong only with a word to show for it. */
function checked(view, given) {
  const answer = keepHeadings(view, given);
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
  const isLaid = ['tables', 'newTables', 'layTables'].some(name => answer[name]?.length);
  if (isLaid || answer.isTableContinued === true || joins.flat().some(isTable)) {
    concerns.add('tables');
  }
  if (
    answer.order?.length ||
    joins.some(ids => ids.some((id, at) => at && id !== ids[at - 1] + 1))
  ) {
    concerns.add('order');
  }
  // Its labels were loose words, and nobody has described it yet.
  if (answer.charts?.length) concerns.add('order').add('pictures');
  const isRevealed = ({ id, role } = {}) => id > blocks.length && role !== 'Artifact';
  if (answer.isPictureMissing || listOf(answer.roles).some(entry => isRevealed(entry || {}))) {
    concerns.add('pictures');
  }
  return concerns;
}

/** Letters of a page that a picture of the page before has taken are more than a label. */
const SWALLOWED = 20;
const isSwallowed = before =>
  before.some(
    ({ role, text }) => role === 'Figure' && (text.match(/\p{L}/gu)?.length || 0) >= SWALLOWED
  );

/** So many very short texts one after the other are mostly the labels of a chart, a map or a plan. */
const LOOSE = 5;
const MOST_LABEL = 12;
const hasLooseLabels = blocks => {
  let run = 0;
  return blocks.some(({ role, text, rows }) => {
    const isLabel = role === 'P' && !rows && text && text.length <= MOST_LABEL;
    run = isLabel ? run + 1 : 0;
    return run >= LOOSE;
  });
};

const fieldsIn = blocks =>
  blocks.flatMap(({ lines = [] }) => lines).filter(({ kind }) => kind === 'field').length;

const isOnly = (concerns, allowed) => [...concerns].every(concern => allowed.has(concern));

const hasChart = ({ before, blocks }) =>
  [...before, ...blocks].some(
    ({ role, text }) => role === 'Figure' && (text.match(/[\p{L}\p{N}]+/gu)?.length || 0) >= LABELS
  );

/** Never without a person. On a page with a chart too many faults were called small that were not. */
const isForPerson = (view, answer) =>
  isMisleading(answer) || (answer.harm === 'small' && hasChart(view));

/**
 * Faults that keep nobody from understanding the page. Not what is said of letters, pictures and
 * tables: a value under a wrong head was called small as well.
 */
const isSmall = (view, answer) =>
  answer.verdict === 'wrong' &&
  answer.harm === 'small' &&
  !isForPerson(view, answer) &&
  isOnly(concernsOf(view, answer), OF_SILENCE);

/** Why a person has to look at a page, after what was said about it. */
const reasonsOf = (view, answer) => [
  ...new Set(
    // What it wants to correct says it too, when it names no fault.
    [...(answer.problems.length ? answer.problems : concernsOf(view, answer))]
      .map(problem => REASONS[problem])
      .concat(answer.isPictureMissing ? ['picture-text'] : [])
  )
];

/**
 * Whether a table that was laid again is not right, or nobody can say so. Its heads can stand over the
 * wrong values then, which is worse than a value without a head.
 */
const isLaidWrong = (view, answer) =>
  !answer ||
  answer.verdict === 'unsure' ||
  (!isRight(answer) &&
    (concernsOf(view, answer).has('tables') || (isMisleading(answer) && !answer.problems.length)));

/** Whether an answer says that one thing is right, and nothing else about it. */
const isFoundRight = (answer, about) => {
  const own = listOf(answer.doubts).filter(entry => entry?.about === about);
  return own.length > 0 && own.every(({ found }) => found === 'right');
};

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
 *   without one stays as it is. Null when the look failed: then it gets `not-looked-at`, and only the
 *   first page when every look failed.
 * @returns {Promise<Object>} How many pages were `skipped`, `confirmed`, `corrected`, `doubted`,
 *   `unfounded`, `small` and `failed`, and how many steps of corrections were `refusals`, by code;
 *   `taken-back`: pages whose table is again as it was before it was laid; `unproven`: the same for a
 *   table that was only laid after the second look.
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
  /** Pages whose first table is the last one of the page before. */
  const continued = new Set();
  /** Only when all pages are corrected: what is known of a page holds for its own tables. */
  const continueTables = () => {
    // A table over many pages is put together from its end.
    for (const page of [...continued].sort((a, b) => b - a)) {
      const reason = whyApart(plan, page);
      if (reason) stats.refusals[reason] = (stats.refusals[reason] || 0) + 1;
      else continueTable(plan, pages, page);
    }
    continued.clear();
  };
  /**
   * Applies what is possible. `isDone`: nothing is left to wish for but to silence something that has
   * to be read.
   */
  const correct = (view, answer) => {
    const {
      isChanged: isApplied,
      hasLaid,
      refused,
      notes = []
    } = applyReview(plan, pages, view, answer);
    let isChanged = isApplied;
    if (answer.isTableContinued === true) {
      const reason = whyApart(plan, view.index);
      if (reason) {
        refused.push(reason);
        notes.push(adviceOf(reason));
      } else {
        continued.add(view.index);
        isChanged = true;
      }
    }
    for (const code of refused) stats.refusals[code] = (stats.refusals[code] || 0) + 1;
    return {
      isChanged,
      hasLaid,
      notes,
      isDone: refused.every(code => code === 'would-be-silent'),
      isSilenceOnly: !isChanged && refused.length > 0
    };
  };
  const setReasons = (page, change) => {
    const own = plan.pages[page];
    own.reasons = [...new Set(change(own.reasons || []))];
  };
  /**
   * What has to be answered about a page: what we doubt ourselves, and what the look before found wrong.
   * Otherwise the flag for one mistake is gone because another one was mended.
   */
  const doubtsAbout = ({ index, before, blocks }, first) => {
    const own = plan.pages[index].reasons || [];
    const isSureScan = own.includes(SCAN) && !own.some(reason => UNSURE_SCAN.has(reason));
    // Nobody compares all values of a table with the picture.
    const hasTable = [...before, ...blocks].some(({ rows }) => rows);
    return [
      ...Object.keys(ASKED).filter(
        about =>
          (DOUBTS.has(ASKED[about]) && own.includes(ASKED[about])) ||
          (about === 'order' && hasLooseLabels(blocks)) ||
          (about === 'pictures' && isSwallowed(before)) ||
          (about === 'fields' && fieldsIn(blocks) >= FEW_FIELDS) ||
          (first && concernsOf(viewOf.get(index), first).has(about))
      ),
      ...(isSureScan && !hasTable ? ['letters'] : [])
    ];
  };
  /** Reasons for what was asked, or found doubtful, and not answered with `right`. */
  const openAfter = (view, answer, first) =>
    Object.keys(ASKED)
      .filter(
        about =>
          !isFoundRight(answer, about) &&
          (doubtsAbout(view, first).includes(about) ||
            listOf(answer.doubts).some(entry => entry?.about === about))
      )
      .map(about => ASKED[about]);
  /** No fault has a name for it: the order of the fields can be right on paper. */
  const apartFields = (view, answer, first) =>
    openAfter(view, answer, first).filter(reason => reason === ASKED.fields);
  /**
   * What we doubted ourselves is settled, each doubt only by an answer about it. Every other reason
   * stays, such as a field without a sure name.
   */
  const settle = (view, answer, first) => {
    const page = view.index;
    const open = openAfter(view, answer, first);
    if (isFoundRight(answer, 'pictures')) drawnRight.add(page);
    const isRead =
      doubtsAbout(view, first).includes('letters') &&
      isFoundRight(answer, 'letters') &&
      !first?.problems.includes('letters');
    plan.pages[page].isConfirmed = !open.includes(ASKED.tables);
    setReasons(page, own => [
      ...own.filter(reason => !DOUBTS.has(reason) && !(isRead && reason === SCAN)),
      ...open,
      ...(first ? lasting(first) : [])
    ]);
  };
  /** Nothing new to look at, but only a page that was found right loses what we doubted. */
  const leave = (page, more) => setReasons(page, own => [...own, ...more]);
  const doubt = (page, more) => {
    stats.doubted += 1;
    setReasons(page, reasons => [...reasons, ...(more.length ? more : ['unsure-order'])]);
  };
  const ask = (views, notesOf = () => [], firstOf = () => undefined) =>
    reviewPages(
      views.map(view => ({
        page: view.index,
        text: describeBlocks(view, notesOf(view.index), doubtsAbout(view, firstOf(view.index))),
        marks: marksOf(view)
      })),
      plan
    );

  /** Pages whose pictures are right, also one that goes on from the page before. */
  const drawnRight = new Set();
  /** Whatever the looks say: a title that nobody reads is not lost without a word. */
  const finish = (last = blocksOf(plan, pages)) => {
    for (const { index, hidden, before } of last) {
      if (isSwallowed(before) && !drawnRight.has(index)) leave(index, ['silent-text']);
      if (hidden.some(({ isUnread, titleOf }) => isUnread || titleOf))
        leave(index, ['silent-text']);
    }
    return stats;
  };

  const all = blocksOf(plan, pages);
  const views = all.filter(needsLook);
  stats.skipped = pages.length - views.length;
  if (!views.length) return stats;
  // Nobody hears that something has to be written or ticked there, and the look takes it for small.
  for (const { index } of views) if (hasDrawnBlanks(pages[index])) leave(index, ['form-label']);
  const answers = (await ask(views)) || new Map();
  const viewOf = new Map(views.map(view => [view.index, view]));
  const isLaying = [...answers.values()].some(answer => answer?.layTables?.length);
  /** The plan before any correction, to go back to when a table that was laid is not right. */
  const start = isLaying ? structuredClone(plan.children) : null;
  const changed = new Map();
  /** Pages with a table that was laid again, and those with one joined to the page before. */
  const laid = new Set();
  const joined = new Set();
  /** What was not possible, by page: said when the page is shown again. */
  const notes = new Map();
  /** Pages that are as before, because nothing of a correction was possible. */
  const unchanged = new Set();
  /** Pages that were to be looked at, and it could not be done. */
  const failed = [];
  for (const view of views) {
    const { index } = view;
    const answer = answers.get(index) && checked(view, answers.get(index));
    if (!answer) {
      stats.failed += 1;
      if (answers.has(index)) failed.push(index);
      continue;
    }
    if (isRight(answer)) {
      stats.confirmed += 1;
      settle(view, answer);
      continue;
    }
    const isUnsure = answer.verdict === 'unsure';
    const made = isUnsure ? {} : correct(view, answer);
    // What could not be done is worth another try, but not to silence something.
    if (made.isChanged || made.isDone === false) {
      changed.set(index, answer);
      if (made.hasLaid) laid.add(index);
      if (continued.has(index)) joined.add(index);
      notes.set(index, made.notes);
      if (!made.isChanged) unchanged.add(index);
      continue;
    }
    const concerns = concernsOf(view, answer);
    const isUnfounded =
      !isUnsure &&
      !isForPerson(view, answer) &&
      (made.isSilenceOnly && made.isDone ? isOnly(concerns, OF_SILENCE) : !concerns.size);
    // Called wrong, but nothing that is wrong was named and nobody is misled: what we doubted stays
    // in doubt.
    if (isUnfounded || isSmall(view, answer)) {
      stats[isUnfounded ? 'unfounded' : 'small'] += 1;
      leave(index, openAfter(view, answer));
    } else doubt(index, [...reasonsOf(view, answer), ...apartFields(view, answer)]);
  }
  // No look worked at all: said once for the file, and not on hundreds of pages.
  for (const index of failed.length === views.length ? failed.slice(0, 1) : failed)
    leave(index, ['not-looked-at']);
  if (!changed.size) return finish(all);

  continueTables();
  normalizePlan(plan, pages);
  let again = blocksOf(plan, pages).filter(({ index }) => changed.has(index));
  const second =
    (await ask(
      again,
      page => notes.get(page),
      page => changed.get(page)
    )) || new Map();
  const answerTo = view =>
    second.get(view.index) ? checked(view, second.get(view.index)) : undefined;
  const wrong = new Set(
    again
      .filter(view => laid.has(view.index) && isLaidWrong(view, answerTo(view)))
      // Not all right, but no longer several rows in one cell: that is better than before.
      .filter(view => !isLaidBetter(viewOf.get(view.index), view))
      .map(({ index }) => index)
  );
  if (wrong.size) {
    for (const view of again) {
      const { index } = view;
      if (!wrong.has(index)) continue;
      const answer = answerTo(view);
      const reasons = answer && !isRight(answer) ? reasonsOf(view, answer) : [];
      doubt(index, ['unsure-table', ...reasons, ...lasting(changed.get(index))]);
    }
    stats.refusals['taken-back'] = wrong.size;
    // All corrections once more, but for the tables that were laid wrongly.
    plan.children = start;
    for (const view of blocksOf(plan, pages)) {
      const { index } = view;
      if (!changed.has(index)) continue;
      applyReview(plan, pages, view, changed.get(index), { isLaying: !wrong.has(index) });
      if (joined.has(index) && !wrong.has(index) && !whyApart(plan, index)) continued.add(index);
    }
    continueTables();
    normalizePlan(plan, pages);
    again = blocksOf(plan, pages).filter(({ index }) => changed.has(index) && !wrong.has(index));
  }
  let isChanged = false;
  /** Nobody looks a third time: a table that is only laid now stays when code can tell that it is better. */
  const isLayingAgain = again.some(view => answerTo(view)?.layTables?.length);
  const middle = isLayingAgain ? structuredClone(plan.children) : null;
  const madeNow = new Map();
  for (const view of again) {
    const { index } = view;
    const first = changed.get(index);
    const answer = answerTo(view);
    // Twice the same page, once wrong and once right: a person decides.
    if (answer && isRight(answer) && !unchanged.has(index)) {
      stats.corrected += 1;
      settle(view, answer, first);
      continue;
    }
    if (!answer || answer.verdict === 'unsure' || isRight(answer)) {
      const last = answer && !isRight(answer) ? answer : first;
      doubt(index, [...reasonsOf(view, last), ...lasting(first)]);
      continue;
    }
    const concerns = concernsOf(view, answer);
    const made = correct(view, answer);
    isChanged ||= made.isChanged;
    if (made.isChanged) madeNow.set(index, { view, answer, hasLaid: made.hasLaid });
    const isSettled =
      made.isDone &&
      !isForPerson(view, answer) &&
      (hasCorrections(answer)
        ? isOnly(concerns, made.isSilenceOnly ? OF_SILENCE : SMALL)
        : !concerns.size);
    if (isSettled) {
      stats.corrected += 1;
      leave(index, [...openAfter(view, answer, first), ...lasting(first)]);
    } else if (isSmall(view, answer) && (!made.isChanged || isOnly(concerns, SMALL))) {
      stats.small += 1;
      leave(index, [...openAfter(view, answer, first), ...lasting(first)]);
    }
    // Better, but nobody has seen it.
    else
      doubt(index, [
        ...reasonsOf(view, answer),
        ...apartFields(view, answer, first),
        ...lasting(first)
      ]);
  }
  const joinedNow = [...continued];
  continueTables();
  if (isChanged) normalizePlan(plan, pages);
  const relaid = [...madeNow].filter(([, { hasLaid }]) => hasLaid).map(([index]) => index);
  if (!relaid.length) return finish();
  const now = blocksOf(plan, pages);
  const unproven = new Set(
    relaid.filter(index => !isLaidBetter(madeNow.get(index).view, now[index]))
  );
  if (!unproven.size) return finish(now);
  stats.refusals.unproven = unproven.size;
  plan.children = middle;
  for (const view of blocksOf(plan, pages)) {
    const { index } = view;
    if (!madeNow.has(index)) continue;
    const isLaying = !unproven.has(index);
    applyReview(plan, pages, view, madeNow.get(index).answer, { isLaying });
    if (joinedNow.includes(index) && isLaying && !whyApart(plan, index)) continued.add(index);
  }
  continueTables();
  normalizePlan(plan, pages);
  return finish();
}
