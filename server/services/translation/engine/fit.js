// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a translated text still fits where it stands on the slide.
 *
 * German is about a third longer than English, so this is where a translated
 * deck goes wrong most often. The original is measured the same way: a box
 * that was already too full is not reported, unless it got worse.
 *
 * @module services/translation/engine/fit
 */
import { EMU_PER_POINT, boxOf, tableRowsOf, tableTopOf } from './slideStyles.js';
import { measureParagraphs } from './textMeasure.js';

/** Part of a line a text may be over before it counts: the measure is an estimate. */
const LINE_TOLERANCE = 0.5;

/** How much of a text that grows without wrapping grows to the right. */
const GROWS_RIGHT = { ctr: 0.5, r: 0 };

const sum = values => values.reduce((total, value) => total + value, 0);
const sizeOf = paragraphs => paragraphs.reduce((max, item) => Math.max(max, item.size), 0);

/**
 * Measure a text box.
 *
 * @returns {{ over: number, percent: number, brokenWords: number, offSlide: boolean } | null}
 *   `over`: points of text below the box; `percent`: how much of the box is used.
 */
export function measureShape(shape, styles) {
  const box = boxOf(shape, styles);
  if (!box || box.width <= 0 || box.height <= 0) return null;
  const need = measureParagraphs(box.paragraphs, box.wraps ? box.width : Infinity);
  const over = need.height - box.height - sizeOf(box.paragraphs) * LINE_TOLERANCE;

  let offSlide = false;
  if (!box.wraps) {
    const slideWidth = styles.slideSize.width / EMU_PER_POINT;
    const left = box.rect.x / EMU_PER_POINT;
    const boxWidth = box.rect.width / EMU_PER_POINT;
    const extra = need.width - boxWidth;
    const share = GROWS_RIGHT[box.align] ?? 1;
    offSlide =
      left + boxWidth + extra * share > slideWidth || (extra > 0 && left - extra * (1 - share) < 0);
  }
  return {
    over: Math.max(0, over),
    percent: Math.round((need.height / box.height) * 100),
    brokenWords: need.brokenWords,
    offSlide
  };
}

/**
 * Measure a table. Its rows grow with the text, so the question is whether
 * its end is still on the slide.
 */
export function measureTable(table, frame, styles) {
  const top = tableTopOf(frame);
  if (top === null) return null;
  const heights = [];
  const spanning = [];
  let brokenWords = 0;
  for (const [index, row] of tableRowsOf(table, styles).entries()) {
    heights.push(row.height);
    for (const cell of row.cells) {
      const text = measureParagraphs(cell.paragraphs, Math.max(1, cell.width));
      brokenWords += text.brokenWords;
      const need = text.height + cell.margin;
      if (cell.rows > 1) spanning.push({ need, from: index, to: index + cell.rows });
      else heights[index] = Math.max(heights[index], need);
    }
  }
  // A cell over several rows makes the last of them higher when it needs more than all have.
  for (const { need, from, to } of spanning) {
    const last = Math.min(to, heights.length) - 1;
    const have = sum(heights.slice(from, last + 1));
    heights[last] += Math.max(0, need - have);
  }
  const height = sum(heights);
  const slideHeight = styles.slideSize.height / EMU_PER_POINT;
  return {
    over: Math.max(0, top + height - slideHeight),
    percent: Math.round(((top + height) / slideHeight) * 100),
    brokenWords,
    offSlide: false
  };
}

/**
 * What got worse between the original and the translation.
 *
 * @param {Object|null} before
 * @param {Object|null} after
 * @returns {Array<{ code: string, percent?: number }>}
 */
export function compareFit(before, after) {
  if (!before || !after) return [];
  const findings = [];
  if (after.over > before.over + 1) {
    findings.push({ code: 'textTooLong', percent: after.percent, percentBefore: before.percent });
  }
  if (after.brokenWords > before.brokenWords) findings.push({ code: 'wordTooWide' });
  if (after.offSlide && !before.offSlide) findings.push({ code: 'textOffSlide' });
  return findings;
}
