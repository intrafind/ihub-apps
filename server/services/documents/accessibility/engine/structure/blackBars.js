// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Names and values that somebody has blacked out in a list: bars over the lines of two columns. The
 * eye sees how many rows there are and that something was taken out, and a screen reader found
 * empty cells, or no table at all.
 *
 * @module services/documents/accessibility/engine/structure/blackBars
 */
import { heightOf, widthOf } from '../boxes.js';

/** Points: as high as a line of text. */
const LOWEST = 6;
const HIGHEST = 20;
const NARROWEST = 3;
const NEAR = 1;
/** So many rows with bars of two columns are no chart and no ornament. */
const FEWEST = 3;
const MOST_SHAPES = 5000;

const isBar = ({ box, points, hasCurves, isPicture, isFilled, color }) =>
  !isPicture &&
  !hasCurves &&
  points >= 4 &&
  points <= 5 &&
  isFilled !== false &&
  Boolean(color) &&
  color.every(part => part < 30) &&
  heightOf(box) >= LOWEST &&
  heightOf(box) <= HIGHEST &&
  widthOf(box) >= NARROWEST;

/** The bars that begin, or end, at the same place as enough others. */
function alignedIn(bars) {
  const places = new Map();
  for (const bar of bars) {
    for (const side of [0, 2]) {
      const key = `${side}/${Math.round(bar.box[side] / NEAR)}`;
      if (!places.has(key)) places.set(key, []);
      places.get(key).push(bar);
    }
  }
  return new Set([...places.values()].filter(({ length }) => length >= FEWEST).flat());
}

/**
 * @param {Object[]} shapes - Of the page, as they are drawn.
 * @param {Object[]} glyphs - Those of the page.
 * @returns {{ box: number[], isBlackened: boolean, shapes: Object[] }[]} In the form of the boxes
 *   to tick: signs in the text.
 */
export function blackBarsOf(shapes, glyphs) {
  if (shapes.length > MOST_SHAPES) return [];
  const bars = shapes.filter(isBar);
  if (bars.length < 2 * FEWEST) return [];
  const aligned = alignedIn(bars);
  const isLevel = (one, other) =>
    Math.abs(one.box[1] - other.box[1]) < NEAR && Math.abs(one.box[3] - other.box[3]) < NEAR;
  // Bars of one length are a pattern; those over names are as long as the names.
  const pairs = [...aligned].filter(bar =>
    bars.some(
      other =>
        aligned.has(other) &&
        isLevel(bar, other) &&
        (other.box[0] > bar.box[2] + 1 || other.box[2] < bar.box[0] - 1)
    )
  );
  const lengths = new Set(pairs.map(({ box }) => Math.round(widthOf(box))));
  const rows = new Set(pairs.map(({ box }) => Math.round(box[1])));
  if (rows.size < FEWEST || lengths.size < FEWEST) return [];
  // White letters on a dark ground are read.
  const isRead = ({ box }) =>
    glyphs.some(
      ({ isSpace, turn, form, u0, u1, base }) =>
        !isSpace && !turn && !form && u0 < box[2] && u1 > box[0] && base > box[1] && base < box[3]
    );
  return pairs
    .filter(bar => !isRead(bar))
    .map(bar => ({ box: bar.box, isBlackened: true, shapes: [bar] }));
}
