// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Comparing two evaluation runs (#4433): which numbers changed, by how much,
 * and whether that is better or worse. Pure, so the compare page and its
 * tests read the same rules.
 *
 * @module features/admin/components/guardrails/evalCompare
 */

/** The numbers the compare view shows, and which direction is better. */
export const COMPARED = Object.freeze([
  { key: 'precision', ratio: true, higherIsBetter: true },
  { key: 'recall', ratio: true, higherIsBetter: true },
  { key: 'missed', ratio: false, higherIsBetter: false },
  { key: 'invented', ratio: false, higherIsBetter: false }
]);

/**
 * The change from `before` to `after` of one number: percentage points for a
 * ratio, a count otherwise; `null` when either side has no number.
 *
 * @param {number|null|undefined} before
 * @param {number|null|undefined} after
 * @param {{ratio: boolean, higherIsBetter: boolean}} measure
 * @returns {{delta: number, direction: 'better'|'worse'|'same'}|null}
 */
export function changeOf(before, after, { ratio, higherIsBetter }) {
  if (typeof before !== 'number' || typeof after !== 'number') return null;
  // A ratio changes by the difference of the whole percentages shown next to
  // it, so the change never contradicts the two numbers.
  const delta = ratio ? Math.round(after * 100) - Math.round(before * 100) : after - before;
  if (delta === 0) return { delta, direction: 'same' };
  return { delta, direction: delta > 0 === higherIsBetter ? 'better' : 'worse' };
}

/**
 * The detector of each run to compare: the same key on both sides when there
 * is one (a guardrail measured again after a change), else the first of each.
 *
 * @param {Object} left - A run
 * @param {Object} right - A run
 * @returns {{left: string|null, right: string|null}} Detector keys
 */
export function defaultPair(left, right) {
  const leftKeys = (left?.detectors || []).map(detector => detector.key);
  const rightKeys = new Set((right?.detectors || []).map(detector => detector.key));
  const shared = leftKeys.find(key => rightKeys.has(key));
  if (shared) return { left: shared, right: shared };
  return {
    left: leftKeys[0] ?? null,
    right: right?.detectors?.[0]?.key ?? null
  };
}

/**
 * One row per kind either detector reports, in the order of the first,
 * then the kinds only the second has.
 *
 * @param {Object|null} left - A detector result of a run
 * @param {Object|null} right
 * @returns {Array<{kind: string, left: Object|null, right: Object|null}>}
 */
export function kindRows(left, right) {
  const kinds = [
    ...Object.keys(left?.byKind || {}),
    ...Object.keys(right?.byKind || {}).filter(kind => !(kind in (left?.byKind || {})))
  ];
  return kinds.map(kind => ({
    kind,
    left: left?.byKind?.[kind] ?? null,
    right: right?.byKind?.[kind] ?? null
  }));
}

/**
 * Why the numbers of two runs may not be comparable, if they may not.
 *
 * @param {Object} left - A run
 * @param {Object} right - A run
 * @returns {'otherSet'|'setChanged'|null}
 */
export function comparability(left, right) {
  if (!left || !right) return null;
  if (left.setId !== right.setId) return 'otherSet';
  if (left.setContentHash && right.setContentHash && left.setContentHash !== right.setContentHash) {
    return 'setChanged';
  }
  return null;
}

/**
 * The totals over the kinds both detectors cover, so a detector that gained
 * kinds is not judged on numbers the other never had. `null` when they share
 * no covered kind.
 *
 * @param {Array<{left: Object|null, right: Object|null}>} rows - From {@link kindRows}
 * @returns {{left: Object, right: Object}|null}
 */
export function sharedTotals(rows) {
  const covered = row => row && row.covered !== false;
  const shared = rows.filter(row => covered(row.left) && covered(row.right));
  if (shared.length === 0) return null;
  const total = side => {
    const sum = key => shared.reduce((acc, row) => acc + (Number(row[side][key]) || 0), 0);
    const right = sum('right');
    const missed = sum('missed');
    const invented = sum('invented');
    return {
      right,
      missed,
      invented,
      precision: right + invented > 0 ? right / (right + invented) : null,
      recall: right + missed > 0 ? right / (right + missed) : null
    };
  };
  return { left: total('left'), right: total('right') };
}
