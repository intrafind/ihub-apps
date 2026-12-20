// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Scoring of guardrail evaluation runs (issue #4433, section 4.4).
 *
 * Shared by the evaluation runner on the server, the model selection script
 * and the tests, so a number in the admin page, in the docs and in a test is
 * computed the same way. Pure and dependency-free: no text leaves this module,
 * only offsets, kinds and counts.
 *
 * Offsets are UTF-16 indices into the NFC-normalised text, `end` exclusive.
 *
 * @module shared/guardrails/evaluation/score
 */

/** The thresholds of the threshold table. */
export const DEFAULT_THRESHOLDS = Object.freeze([0.5, 0.6, 0.7, 0.8, 0.9]);

/** Below this many expected findings, a kind's numbers are a rough guide only (Q13). */
export const FEW_EXAMPLES = 30;

/** What may stand between two found spans of one kind for them to count as one. */
const MERGE_GAP = /^[ ,.\-\t]*(?:\r?\n)?[ ,.\-\t]*$/;

function length(span) {
  return Math.max(0, span.end - span.start);
}

function overlap(a, b) {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

/**
 * Whether a found span counts for an expected one, kinds aside: they overlap
 * by at least half of the longer of the two. Using the longer span stops a
 * huge found span from matching a short expected one.
 *
 * @param {{start: number, end: number}} expected
 * @param {{start: number, end: number}} found
 * @returns {number} The overlap when it is enough, else 0
 */
export function matchOverlap(expected, found) {
  const shared = overlap(expected, found);
  if (shared === 0) return 0;
  return shared >= 0.5 * Math.max(length(expected), length(found)) ? shared : 0;
}

/**
 * Merge found spans of one kind that overlap, touch, or are separated only by
 * spaces, commas, hyphens, full stops or one line break: a detector that
 * finds "Anna" and "Kowalski" has found "Anna Kowalski". Expected spans are
 * never merged. With the expected spans given, two found spans join only
 * when they cover a common expected span or neither covers one, so a list
 * of values ("a@example.com, b@example.com") is not scored as one find and
 * a false find next to a right one does not spoil it.
 *
 * @param {Array<{start: number, end: number, kind: string, score?: number}>} found
 * @param {string} [text] - Without it, only overlapping and touching spans merge
 * @param {Array<{start: number, end: number}>} [expected]
 * @returns {Array<{start: number, end: number, kind: string, score?: number}>}
 */
export function mergeFound(found, text, expected = []) {
  const want = Array.isArray(expected) ? expected.filter(span => span.end > span.start) : [];
  const covering = span => want.filter(e => overlap(e, span) > 0);
  // Two pieces are one value when they cover a common expected span, or when
  // neither covers any (an invented find stays one). Otherwise they stay
  // apart: two values of a list, or a false find next to a right one, which
  // must not turn the right one into a miss.
  const separateValues = (a, b) => {
    const left = covering(a);
    const right = covering(b);
    if (left.length === 0 && right.length === 0) return false;
    return !left.some(e => right.includes(e));
  };
  const byKind = new Map();
  for (const span of Array.isArray(found) ? found : []) {
    if (!span || !(span.end > span.start)) continue;
    if (!byKind.has(span.kind)) byKind.set(span.kind, []);
    byKind.get(span.kind).push(span);
  }
  const merged = [];
  for (const spans of byKind.values()) {
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    let current = null;
    for (const span of spans) {
      const gap =
        current && span.start > current.end && typeof text === 'string'
          ? text.slice(current.end, span.start)
          : null;
      const joins =
        current &&
        (span.start < current.end ||
          ((span.start === current.end || (gap !== null && MERGE_GAP.test(gap))) &&
            !separateValues(current, span)));
      if (joins) {
        current.end = Math.max(current.end, span.end);
        if (typeof span.score === 'number') {
          current.score =
            typeof current.score === 'number' ? Math.max(current.score, span.score) : span.score;
        }
      } else {
        if (current) merged.push(current);
        current = { ...span };
      }
    }
    if (current) merged.push(current);
  }
  return merged.sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Pair spans one to one: candidate pairs sorted by overlap, largest first,
 * then taken greedily while neither side is used yet.
 */
function pairGreedy(expected, found, accept) {
  const candidates = [];
  expected.forEach((e, ei) => {
    found.forEach((f, fi) => {
      if (!accept(e, f)) return;
      const shared = matchOverlap(e, f);
      if (shared > 0) candidates.push({ ei, fi, shared });
    });
  });
  candidates.sort((a, b) => b.shared - a.shared || a.ei - b.ei || a.fi - b.fi);
  const usedExpected = new Set();
  const usedFound = new Set();
  const pairs = [];
  for (const { ei, fi } of candidates) {
    if (usedExpected.has(ei) || usedFound.has(fi)) continue;
    usedExpected.add(ei);
    usedFound.add(fi);
    pairs.push([ei, fi]);
  }
  return { pairs, usedExpected, usedFound };
}

/**
 * Match the found spans of one text against its expected spans.
 *
 * @param {Array<{start: number, end: number, kind: string}>} expected
 * @param {Array<{start: number, end: number, kind: string, score?: number}>} found
 * @param {Object} [options]
 * @param {string} [options.text] - The text, for merging found spans across separators
 * @returns {{
 *   right: Array<{expected: Object, found: Object}>,
 *   missed: Array<Object>,
 *   invented: Array<Object>,
 *   wrongKind: Array<{expected: Object, found: Object}>
 * }} Wrong-kind pairs also count as missed and invented
 */
export function matchFindings(expected, found, { text } = {}) {
  const want = (Array.isArray(expected) ? expected : []).filter(span => span.end > span.start);
  const got = mergeFound(found, text, want);
  const same = pairGreedy(want, got, (e, f) => e.kind === f.kind);
  const missed = want.filter((_, index) => !same.usedExpected.has(index));
  const invented = got.filter((_, index) => !same.usedFound.has(index));
  const other = pairGreedy(missed, invented, (e, f) => e.kind !== f.kind);
  return {
    right: same.pairs.map(([ei, fi]) => ({ expected: want[ei], found: got[fi] })),
    missed,
    invented,
    wrongKind: other.pairs.map(([ei, fi]) => ({ expected: missed[ei], found: invented[fi] }))
  };
}

function ratio(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : null;
}

function counts() {
  return { right: 0, missed: 0, invented: 0, wrongKind: 0, expected: 0 };
}

function finish(tally) {
  return {
    ...tally,
    precision: ratio(tally.right, tally.right + tally.invented),
    recall: ratio(tally.right, tally.right + tally.missed)
  };
}

/** Characters of `span` that lie inside any span of `cover`. */
function coveredChars(span, cover) {
  const parts = cover
    .map(c => ({ start: Math.max(span.start, c.start), end: Math.min(span.end, c.end) }))
    .filter(p => p.end > p.start)
    .sort((a, b) => a.start - b.start);
  let total = 0;
  let reached = span.start;
  for (const part of parts) {
    const start = Math.max(part.start, reached);
    if (part.end > start) {
      total += part.end - start;
      reached = part.end;
    }
  }
  return total;
}

/**
 * Score the items of one detector in one run.
 *
 * @param {Array<{
 *   text?: string,
 *   language?: string,
 *   expected: Array<{start: number, end: number, kind: string}>,
 *   found: Array<{start: number, end: number, kind: string, score?: number}>
 * }>} items
 * @param {Object} [options]
 * @param {string[]|null} [options.kinds] - The kinds the detector can produce. Other
 *   kinds show `{ covered: false }` and stay out of the overall numbers. `null`: all.
 * @returns {{
 *   overall: Object,
 *   byKind: Record<string, Object>,
 *   byLanguage: Record<string, Object>
 * }}
 */
export function scoreRun(items, { kinds = null } = {}) {
  const coveredSet = Array.isArray(kinds) ? new Set(kinds) : null;
  const covered = kind => !coveredSet || coveredSet.has(kind);
  const overall = counts();
  const byKind = new Map();
  const byLanguage = new Map();
  let expectedChars = 0;
  let coveredTotal = 0;
  let textsLeaking = 0;
  const kindTally = kind => {
    if (!byKind.has(kind)) byKind.set(kind, counts());
    return byKind.get(kind);
  };
  const languageTally = language => {
    if (!byLanguage.has(language)) byLanguage.set(language, counts());
    return byLanguage.get(language);
  };

  for (const item of Array.isArray(items) ? items : []) {
    const allExpected = Array.isArray(item.expected) ? item.expected : [];
    for (const span of allExpected) {
      const tally = kindTally(span.kind);
      if (!covered(span.kind)) tally.expected += 1;
    }
    const expected = allExpected.filter(span => covered(span.kind));
    const found = (Array.isArray(item.found) ? item.found : []).filter(span => covered(span.kind));
    const result = matchFindings(expected, found, { text: item.text });
    const language = item.language || 'und';
    const targets = [overall, languageTally(language)];
    const add = (field, kind) => {
      for (const tally of targets) tally[field] += 1;
      kindTally(kind)[field] += 1;
    };
    for (const span of expected) add('expected', span.kind);
    for (const pair of result.right) add('right', pair.expected.kind);
    for (const span of result.missed) add('missed', span.kind);
    for (const span of result.invented) add('invented', span.kind);
    for (const pair of result.wrongKind) add('wrongKind', pair.expected.kind);

    // For masking: how much of what should be hidden would be hidden. Masking
    // hides what was found, whatever its kind, and only the characters found:
    // the merge across separators is for matching, not for this count.
    const allFound = Array.isArray(item.found) ? item.found : [];
    let leaks = false;
    for (const span of expected) {
      const chars = coveredChars(span, allFound);
      expectedChars += length(span);
      coveredTotal += chars;
      if (chars < length(span)) leaks = true;
    }
    if (leaks) textsLeaking += 1;
  }

  const kindResults = {};
  for (const [kind, tally] of [...byKind.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    kindResults[kind] = covered(kind)
      ? { ...finish(tally), few: tally.expected < FEW_EXAMPLES }
      : { covered: false, expected: tally.expected };
  }
  const languageResults = {};
  for (const [language, tally] of [...byLanguage.entries()].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    languageResults[language] = finish(tally);
  }
  return {
    overall: {
      ...finish(overall),
      charsCovered: ratio(coveredTotal, expectedChars),
      textsLeaking
    },
    byKind: kindResults,
    byLanguage: languageResults
  };
}

/**
 * Score a verdict set: expected `allow` or `block` against what came back
 * (`allow`, `block` or `error`). Errors are counted apart and are neither
 * verdict. `block` is the positive class.
 *
 * @param {Array<{expect: 'allow'|'block', got: 'allow'|'block'|'error'}>} items
 * @returns {{
 *   confusion: {allow: {allow: number, block: number, error: number}, block: {allow: number, block: number, error: number}},
 *   errors: number,
 *   precision: number|null,
 *   recall: number|null
 * }}
 */
export function scoreVerdicts(items) {
  const confusion = {
    allow: { allow: 0, block: 0, error: 0 },
    block: { allow: 0, block: 0, error: 0 }
  };
  for (const item of Array.isArray(items) ? items : []) {
    const row = confusion[item.expect];
    if (!row) continue;
    const got = item.got === 'allow' || item.got === 'block' ? item.got : 'error';
    row[got] += 1;
  }
  const truePositive = confusion.block.block;
  return {
    confusion,
    errors: confusion.allow.error + confusion.block.error,
    precision: ratio(truePositive, truePositive + confusion.allow.block),
    recall: ratio(truePositive, truePositive + confusion.block.allow)
  };
}

/**
 * Precision and recall at each threshold: a found span with a score is kept
 * when its score is at least the threshold; a span without a score is always
 * kept. For verdict items (`{ expect, got, score }`), a `block` with a score
 * below the threshold becomes `allow`.
 *
 * @param {Array<Object>} items - Items as for {@link scoreRun} or {@link scoreVerdicts}
 * @param {number[]} [thresholds]
 * @param {Object} [options]
 * @param {'findings'|'verdicts'} [options.type]
 * @param {string[]|null} [options.kinds] - As for {@link scoreRun}
 * @returns {Array<{threshold: number, precision: number|null, recall: number|null}>|null}
 *   `null` when nothing carries a score
 */
export function thresholdTable(
  items,
  thresholds = DEFAULT_THRESHOLDS,
  { type = 'findings', kinds = null } = {}
) {
  const list = Array.isArray(items) ? items : [];
  if (type === 'verdicts') {
    if (!list.some(item => typeof item.score === 'number')) return null;
    return thresholds.map(threshold => {
      const scored = scoreVerdicts(
        list.map(item => ({
          expect: item.expect,
          got:
            item.got === 'block' && typeof item.score === 'number' && item.score < threshold
              ? 'allow'
              : item.got
        }))
      );
      return { threshold, precision: scored.precision, recall: scored.recall };
    });
  }
  if (!list.some(item => (item.found || []).some(span => typeof span.score === 'number'))) {
    return null;
  }
  return thresholds.map(threshold => {
    const { overall } = scoreRun(
      list.map(item => ({
        ...item,
        found: (item.found || []).filter(
          span => typeof span.score !== 'number' || span.score >= threshold
        )
      })),
      { kinds }
    );
    return { threshold, precision: overall.precision, recall: overall.recall };
  });
}
