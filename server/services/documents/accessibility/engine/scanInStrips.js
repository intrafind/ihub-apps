// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A scanned page can be stored as many flat pictures, one below the other, each cut to the words in
 * it. They cover less of the page than one large picture would, and the page is a scan all the same.
 *
 * @module services/documents/accessibility/engine/scanInStrips
 */
import { heightOf, join, widthOf } from './boxes.js';

const FEWEST_STRIPS = 6;
/** Points a strip is thick at most. */
const THICKEST = 60;
/** The same at least, on a page with text: a line of words. Photos are cut into finer strips. */
const THINNEST = 6;
/** How many times as long as thick it is. */
const LONG = 3;
/** Of the page: how far the strips reach across it, and how much of its height they fill. */
const REACH = 0.6;
const FILLED = 0.45;
/** Letters of a page that has text beside its scan, such as a stamp and the number of the page. */
const MOST_LETTERS = 300;
const FEW_LETTERS = 20;
/** Points the lengths of strips differ when each is cut to its own words. */
const SAME = 6;
const FEWEST_LENGTHS = 3;

/** Points of an axis that at least one box covers. */
function filled(boxes, axis) {
  let end = -Infinity;
  let sum = 0;
  for (const box of [...boxes].sort((a, b) => a[axis] - b[axis])) {
    sum += Math.max(0, box[axis + 2] - Math.max(end, box[axis]));
    end = Math.max(end, box[axis + 2]);
  }
  return sum;
}

/**
 * @param {Array<{ box: number[] }>} pictures - Of one page.
 * @param {number[]} sheet - The page.
 * @param {number} letters - How many letters of text the page has.
 * @returns {boolean} Whether the pictures are the strips of a scanned page. Photos are too thick,
 *   and a photo in strips beside text has strips of one length.
 */
export function isInStrips(pictures, sheet, letters) {
  if (letters >= MOST_LETTERS || pictures.length < FEWEST_STRIPS) return false;
  const size = [widthOf(sheet), heightOf(sheet)];
  const least = letters < FEW_LETTERS ? 0 : THINNEST;
  // A page can be scanned lying on its side.
  return [1, 0].some(along => {
    const across = 1 - along;
    const strips = pictures
      .map(({ box }) => box)
      .filter(box => {
        const thick = box[along + 2] - box[along];
        return thick >= least && thick <= THICKEST && box[across + 2] - box[across] >= LONG * thick;
      });
    if (strips.length < FEWEST_STRIPS) return false;
    const whole = strips.reduce(join);
    if (whole[across + 2] - whole[across] < REACH * size[across]) return false;
    if (filled(strips, along) < FILLED * size[along]) return false;
    if (letters < FEW_LETTERS) return true;
    const lengths = new Set(strips.map(box => Math.round((box[across + 2] - box[across]) / SAME)));
    return lengths.size >= FEWEST_LENGTHS;
  });
}
