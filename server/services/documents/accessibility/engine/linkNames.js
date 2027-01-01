// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A name for a link that has no words of its own in the structure: what stands under it on the page,
 * what stands at its target in the file, or the words right before it. "Link" alone tells nobody where
 * it goes.
 *
 * @module services/documents/accessibility/engine/linkNames
 */

/** Share of the height of a letter that parts two words. */
const WORD_GAP = 0.2;
/** So many heights of a line may lie between a link and the words before it. */
const NEAR = 3;
/** Points: a target stands a little above its title. */
const ABOVE = 12;
const MOST = 120;

const middle = (box, side) => (box[side] + box[side + 2]) / 2;
const isSeen = ({ code, box, text }) => code > 32 && box && !text?.isHidden;
const isName = words => (words.match(/\p{L}/gu)?.length || 0) > 2;

/** Letters as words, line by line in the order they were written. */
function wordsOf(letters) {
  let words = '';
  letters.forEach(({ code, box }, at) => {
    const last = letters[at - 1]?.box;
    const height = box[3] - box[1];
    const isNext =
      !last || (Math.abs(last[1] - box[1]) < 0.5 * height && box[0] - last[2] < WORD_GAP * height);
    words += (isNext ? '' : ' ') + String.fromCodePoint(code);
  });
  return words.trim();
}

const wordsUnder = ({ characters = [] }, box) =>
  wordsOf(
    characters.filter(
      letter =>
        isSeen(letter) &&
        middle(letter.box, 0) > box[0] &&
        middle(letter.box, 0) < box[2] &&
        middle(letter.box, 1) > box[1] &&
        middle(letter.box, 1) < box[3]
    )
  );

/** The first line at the place a link leads to. Only when the link names the place, not just a page. */
function wordsAt(target, pages, sources) {
  const [, number, generation, place] =
    /^\[\s*(\d+) (\d+) R\s+\/(?:XYZ\s+\S+|FitB?H)\s+(-?[\d.]+)/.exec(target || '') || [];
  if (!number) return '';
  const index = sources.findIndex(({ ref }) => ref.toString() === `${number} ${generation} R`);
  const letters = (pages.find(page => page.index === index)?.characters || []).filter(isSeen);
  const top = Number(place) + ABOVE;
  const below = letters.filter(({ box }) => box[3] <= top);
  if (!below.length) return '';
  const first = below.reduce((best, letter) => (letter.box[3] > best.box[3] ? letter : best));
  const height = first.box[3] - first.box[1];
  const line = below.filter(({ box }) => Math.abs(box[1] - first.box[1]) < 0.5 * height);
  return wordsOf(line.sort((a, b) => a.box[0] - b.box[0]));
}

/** What stands on the same line right before a link. */
function wordsBefore({ characters = [] }, box) {
  const line = characters
    .filter(
      letter =>
        isSeen(letter) &&
        middle(letter.box, 0) < box[0] &&
        middle(letter.box, 1) > box[1] &&
        middle(letter.box, 1) < box[3]
    )
    .sort((a, b) => b.box[0] - a.box[0]);
  const near = [];
  let edge = box[0];
  for (const letter of line) {
    if (edge - letter.box[2] > NEAR * (letter.box[3] - letter.box[1])) break;
    near.unshift(letter);
    edge = letter.box[0];
  }
  return wordsOf(near);
}

/**
 * @param {{ box: number[], target?: string }} link - From `readDocument`.
 * @param {Object} page - Of the link.
 * @param {Object[]} pages - From `readDocument`.
 * @param {Object[]} sources - The pages of the file.
 * @returns {{ own: string, other: string }} `own`: the words under the link; `other`: what its target
 *   or the words before it say. Empty when nothing is a name.
 */
export function nameOfLink({ box, target }, page, pages, sources) {
  const own = wordsUnder(page, box);
  const other = [wordsAt(target, pages, sources), wordsBefore(page, box)].find(isName) || '';
  return { own: own.slice(0, MOST), other: other.slice(0, MOST) };
}
