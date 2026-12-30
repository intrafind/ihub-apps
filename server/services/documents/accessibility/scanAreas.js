// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tells maps, plans, drawings and photos on a scanned page from its text.
 * Recognition finds letters in them as well: hundreds of scraps it is not sure
 * of, with a real word here and there.
 *
 * @module services/documents/accessibility/scanAreas
 */

/** The page is looked at in squares of this size, in pixels at 300 dpi: about as high as two lines. */
export const SQUARE = 100;
/** A picture has at least so many scraps and takes this share of the page. A stamp or a signature has less. */
const LEAST_SCRAPS = 40;
const LEAST_AREA = 0.12;
/** Where more than this share of the words are good, it is text that is hard to read. */
const MOST_GOOD = 0.25;
/** Recognition is this sure of a good word, of 100. */
const GOOD = 70;
const UNCLEAR = 45;
/** A line in a picture with so many good words, or letters in them, is text all the same. */
const LINE_WORDS = 3;
const LINE_LETTERS = 14;
const LINE_SURE = 85;
/** Words further apart than this, in their height, are not one line. */
const LINE_GAP = 1.5;
/** Share of the squares of a picture that do not count for its place, on each side. */
const STRAY = 0.03;
/** Scraps so many squares away are around a word. */
const REACH = 6;

const WORD = /^[(„"‚'»]*\p{L}[\p{L}\-/.]*\p{L}[)“"‘'«.,;:!?]*$/u;
const lettersOf = text => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

/** Whether this is a word or a number, and not a scrap. */
const isGood = ({ text, confidence, isSure }) =>
  isSure ||
  (confidence >= GOOD &&
    ((WORD.test(text) && lettersOf(text) > 2) || /^[-(]?\d[\d.,/:-]+[)%€.,;]*$/.test(text)));

/**
 * What says nothing: numbers and dashes stand in tables and on maps, and a word that is hard to read is still
 * one.
 */
const isUnclear = ({ text, confidence }) =>
  !/\p{L}/u.test(text) || (confidence >= UNCLEAR && WORD.test(text) && lettersOf(text) > 3);

/** Whether a line is text for sure, wherever it stands. */
function isText(words) {
  const sure = words.filter(word => isGood(word) && word.confidence >= LINE_SURE);
  const letters = sure.reduce((sum, { text }) => sum + lettersOf(text), 0);
  const all = words.reduce((sum, { text }) => sum + lettersOf(text), 0);
  return (sure.length >= LINE_WORDS || letters >= LINE_LETTERS) && letters >= 0.6 * all;
}

/** Recognition joins what stands side by side: a line of text and the scraps of the map next to it. */
function partsOf(line) {
  const parts = [];
  for (const word of line.words || []) {
    const before = parts.at(-1)?.at(-1)?.bbox;
    const height = word.bbox.y1 - word.bbox.y0;
    if (before && word.bbox.x0 - before.x1 < LINE_GAP * Math.max(height, before.y1 - before.y0)) {
      parts.at(-1).push(word);
    } else parts.push([word]);
  }
  return parts;
}

const squaresOf = ({ x0, y0, x1, y1 }) => {
  const squares = [];
  for (let y = Math.floor(y0 / SQUARE); y <= Math.floor(y1 / SQUARE); y += 1) {
    for (let x = Math.floor(x0 / SQUARE); x <= Math.floor(x1 / SQUARE); x += 1) {
      squares.push(`${x}/${y}`);
    }
  }
  return squares;
};

/** Squares that touch, or have one empty square between them, belong together. */
function groupsOf(squares) {
  const open = new Set(squares);
  const groups = [];
  for (const start of squares) {
    if (!open.delete(start)) continue;
    const group = [start];
    for (const square of group) {
      const [x, y] = square.split('/').map(Number);
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const next = `${x + dx}/${y + dy}`;
          if (open.delete(next)) group.push(next);
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

/** The outermost squares of a group, without a few that stand far out, such as the signs of a legend. */
function spanOf(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const few = Math.floor(sorted.length * STRAY);
  return [sorted[few], sorted[sorted.length - 1 - few]];
}

/** Whether a word stands in the picture: on its scraps, or between them on all four sides. */
const isWithin = ({ x0, y0, x1, y1 }, group) =>
  isEnclosed(`${Math.floor((x0 + x1) / 2 / SQUARE)}/${Math.floor((y0 + y1) / 2 / SQUARE)}`, group);

function isEnclosed(square, group) {
  if (group.has(square)) return true;
  const [x, y] = square.split('/').map(Number);
  const isNear = (dx, dy) => {
    for (let step = 1; step <= REACH; step += 1) {
      for (const side of [-1, 0, 1]) {
        if (group.has(`${x + dx * step + dy * side}/${y + dy * step + dx * side}`)) return true;
      }
    }
    return false;
  };
  return isNear(-1, 0) && isNear(1, 0) && isNear(0, -1) && isNear(0, 1);
}

/**
 * @param {Object[]} lines - From `startRecognition().read`.
 * @param {{ width: number, height: number }} page
 * @returns {{ lines: Object[], pictures: Array<{ x0: number, y0: number, x1: number, y1: number }>,
 *   groups?: Set<string>[] }}
 *   `lines`: without what was read in the pictures, except lines that are text for sure.
 */
export function withoutPictures(lines, { width, height }) {
  const squares = new Map();
  for (const words of lines.flatMap(partsOf)) {
    const isLine = isText(words);
    for (const word of words) {
      if (!word.text.trim()) continue;
      const kind = isLine || isGood(word) ? 'good' : isUnclear(word) ? 'unclear' : 'scraps';
      const own = squaresOf(word.bbox);
      for (const square of own) {
        if (!squares.has(square)) squares.set(square, { good: 0, unclear: 0, scraps: 0 });
        squares.get(square)[kind] += 1 / own.length;
      }
    }
  }
  const scrappy = [...squares]
    .filter(([, { good, unclear, scraps }]) => scraps > good + unclear)
    .map(([key]) => key);
  const pictures = groupsOf(scrappy).flatMap(group => {
    const members = new Set(group);
    const [left, right] = spanOf(group.map(key => Number(key.split('/')[0])));
    const [top, bottom] = spanOf(group.map(key => Number(key.split('/')[1])));
    const area = {
      x0: left * SQUARE,
      y0: top * SQUARE,
      x1: Math.min(width, (right + 1) * SQUARE),
      y1: Math.min(height, (bottom + 1) * SQUARE)
    };
    const scraps = group.reduce((sum, key) => sum + squares.get(key).scraps, 0);
    // Good words between the scraps count too: they make it a text that was printed badly.
    let good = 0;
    for (const [key, own] of squares) if (isEnclosed(key, members)) good += own.good;
    const isLarge = (area.x1 - area.x0) * (area.y1 - area.y0) >= LEAST_AREA * width * height;
    const isPicture = isLarge && scraps >= LEAST_SCRAPS && good <= MOST_GOOD * (good + scraps);
    return isPicture ? [{ area, group: members }] : [];
  });
  if (!pictures.length) return { lines, pictures: [] };
  const groups = pictures.map(({ group }) => group);
  return { pictures: pictures.map(({ area }) => area), groups, lines: outside(lines, groups) };
}

/** The lines without what stands in pictures that are known. Lines that are text for sure stay. */
export function outside(lines, groups) {
  const isInPicture = ({ bbox }) => groups.some(group => isWithin(bbox, group));
  return lines.flatMap(line => {
    const words = partsOf(line).flatMap(part =>
      isText(part) ? part : part.filter(word => !isInPicture(word))
    );
    return words.length ? [{ ...line, words }] : [];
  });
}

/** Letters in a square of a picture that may be a word too small for a first look, and their share. */
const FEW_LETTERS = 5;
const MOSTLY_LETTERS = 0.6;

/**
 * The squares of a picture, as `[column, row]`, that need no second look: those whose ink does not look like letters.
 *
 * @param {Set<string>[]} groups
 * @param {Map<string, { pieces: number, letters: number }>} ink - From `inkPieces`.
 */
export const squaresToSkip = (groups, ink) =>
  groups
    .flatMap(group => [...group])
    .filter(square => {
      const { pieces = 0, letters = 0 } = ink.get(square) || {};
      return letters < FEW_LETTERS || letters < MOSTLY_LETTERS * pieces;
    })
    .map(square => square.split('/').map(Number));
