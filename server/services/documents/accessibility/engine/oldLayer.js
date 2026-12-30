// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tests the text that somebody's text recognition put on a scanned page long
 * ago. It cannot be seen, so nobody notices its errors, but it is what a screen
 * reader reads out. The page is read again and both texts are compared.
 *
 * @module services/documents/accessibility/engine/oldLayer
 */
import { oddWordsOf } from './fonts/wordTest.js';
import { alongText, scanOf } from './textLayer.js';

/** With fewer letters planStructure calls the page a scan and has it read anyway. */
const LEAST_LETTERS = 20;
/** This much of the text cannot be seen on a page whose text comes from a recognition. */
const MOSTLY = 0.5;
/** White letters are read again only on a page full of them: a title on a photo is no old layer. */
const LEAST_WHITE = 200;
const NEARLY_ALL = 0.9;
/** Pictures over a text can be transparent. A scan is one picture of the whole page. */
const WHOLE_PAGE = 0.85;
/** Fonts of recognition programs that draw nothing. */
const EMPTY_FONT = /glyphless|hiddenhorz/i;
/** The new reading is compared where it is sure of a word, of 100. */
const SURE = 80;
/** So many letters must be compared for an answer. */
const FEWEST_COMPARED = 40;
/** The page is read well when this share of the letters agrees. A good old text has under 1 % others. */
const MOST_WRONG = 0.02;
/** The same where the letters can be seen, and the photo behind them makes reading harder. */
const MOST_WRONG_WHITE = 0.05;
/** Letters the old text does not have at all, such as those of a logo. */
const MOST_MISSING = 0.25;
/** What the new reading needs to take the place of the old text. */
const SURE_PAGE = 85;
const LEAST_KEPT = 0.9;

/** An error of a recognition is no longer than this. */
const LONGEST_ERROR = 3;

const isInside = ([left, bottom, right, top], x, y) =>
  x >= left && x <= right && y >= bottom && y <= top;
const sizeOf = ([left, bottom, right, top]) =>
  Math.max(0, right - left) * Math.max(0, top - bottom);

/**
 * The letters of a page whose text is mostly there only for its picture.
 *
 * @param {Object} page - From `readDocument`.
 * @returns {{ characters: Object[], isUnseen: boolean }|null} Null when most of the text is drawn.
 *   `isUnseen`: it cannot be seen for sure. Without it, white letters may stand on a photo.
 */
export function oldLayerOf(page) {
  const pictures = page.shapes.filter(({ isPicture }) => isPicture);
  if (!pictures.length) return null;
  const area = sizeOf(page.pageBox);
  const walls = pictures.filter(({ box }) => sizeOf(box) >= WHOLE_PAGE * area);
  const letters = page.characters.filter(({ code }) => code > 32);
  if (letters.length < LEAST_LETTERS) return null;
  const unseen = [];
  const white = [];
  for (const character of letters) {
    const { box, text } = character;
    const [x, y] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const isOn = ({ box: own }) => isInside(own, x, y);
    const isEmpty =
      text.isInvisible || text.isClipping || text.alpha < 0.02 || EMPTY_FONT.test(text.font?.name);
    if (isEmpty ? pictures.some(isOn) : walls.some(wall => wall.order > text.order && isOn(wall)))
      unseen.push(character);
    else if (text.color?.every(value => value > 240) && walls.some(isOn)) white.push(character);
  }
  if (unseen.length >= MOSTLY * letters.length) return { characters: letters, isUnseen: true };
  const both = unseen.length + white.length;
  const isLayer = both >= LEAST_WHITE && both >= NEARLY_ALL * letters.length;
  return isLayer ? { characters: letters, isUnseen: false } : null;
}

const middle = values => [...values].sort((a, b) => a - b)[values.length >> 1];

const plain = text =>
  [...text.normalize('NFKC').toLowerCase()].filter(sign => /[\p{L}\p{N}]/u.test(sign));

/**
 * How many letters of a line differ or are missing, where the new reading is sure.
 *
 * @param {Array<{ letter: string, isSure: boolean }>} read
 * @param {string[]} old
 * @returns {{ wrong: number, missing: number }}
 */
function differencesOf(read, old) {
  const width = old.length + 1;
  const costs = new Uint16Array((read.length + 1) * width);
  for (let at = 0; at < width; at += 1) costs[at] = at;
  for (let row = 1; row <= read.length; row += 1) {
    costs[row * width] = row;
    for (let at = 1; at < width; at += 1) {
      const isSame = read[row - 1].letter === old[at - 1];
      costs[row * width + at] = Math.min(
        costs[(row - 1) * width + at - 1] + (isSame ? 0 : 1),
        costs[(row - 1) * width + at] + 1,
        costs[row * width + at - 1] + 1
      );
    }
  }
  let [wrong, missing] = [0, 0];
  let run = { kind: null, length: 0 };
  // Whole words that only one side has were left out, not read wrongly.
  const close = kind => {
    if (run.kind === 'lost') {
      if (run.length > LONGEST_ERROR) missing += run.length;
      else wrong += run.length;
    }
    if (run.kind === 'added' && run.length <= LONGEST_ERROR) wrong += run.length;
    run = { kind, length: 0 };
  };
  const note = (kind, isSure) => {
    if (run.kind !== kind) close(kind);
    if (isSure) run.length += 1;
  };
  let [row, at] = [read.length, old.length];
  while (row || at) {
    const cost = costs[row * width + at];
    const isSame = row && at && read[row - 1].letter === old[at - 1];
    if (row && at && cost === costs[(row - 1) * width + at - 1] + (isSame ? 0 : 1)) {
      close(null);
      if (!isSame && read[row - 1].isSure) wrong += 1;
      row -= 1;
      at -= 1;
    } else if (row && cost === costs[(row - 1) * width + at] + 1) {
      note('lost', read[row - 1].isSure);
      row -= 1;
    } else {
      note('added', (read[row - 1] ?? read[0]).isSure && (read[row] ?? read.at(-1)).isSure);
      at -= 1;
    }
  }
  close(null);
  return { wrong, missing };
}

/**
 * Compares the old text with a new reading, line by line.
 *
 * @param {{ lines: Array<{ words: Array<{ text: string, box: number[], confidence?: number }> }>,
 *   turn?: number }} read
 * @param {Object[]} characters - Of the old text.
 * @returns {{ letters: number, missing: number, share: number }} `letters`: how many the new reading
 *   is sure of. `share`: how many of those that both have are different.
 */
export function compareReadings(read, characters) {
  const turn = (read.turn ?? 0) % 4;
  const places = characters.map(({ code, box }) => {
    const [from, low, to, high] = alongText(box, turn);
    return { text: String.fromCodePoint(code), u: (from + to) / 2, v: (low + high) / 2 };
  });
  let [letters, wrong, missing] = [0, 0, 0];
  for (const { words } of read.lines) {
    const boxes = words.map(({ box }) => alongText(box, turn));
    const from = Math.min(...boxes.map(box => box[0])) - 1;
    const low = middle(boxes.map(box => box[1]));
    const to = Math.max(...boxes.map(box => box[2])) + 1;
    const high = middle(boxes.map(box => box[3]));
    const own = words.flatMap(({ text, confidence = 100 }) =>
      plain(text).map(letter => ({ letter, isSure: confidence >= SURE }))
    );
    const old = places
      .filter(({ u, v }) => u >= from && u <= to && v >= low && v <= high)
      .sort((a, b) => a.u - b.u)
      .flatMap(({ text }) => plain(text));
    const sure = own.filter(({ isSure }) => isSure).length;
    if (!sure) continue;
    const found = differencesOf(own, old);
    letters += sure;
    wrong += Math.min(sure, found.wrong);
    missing += found.missing;
  }
  const compared = letters - missing;
  return { letters, missing, share: compared > 0 ? wrong / compared : 0 };
}

const textIn = lines => lines.map(({ words }) => words.map(({ text }) => text).join(' ')).join(' ');

/** The old text with its own spaces, in the order of the file. */
const oldTextOf = (page, characters) => {
  const own = new Set(characters);
  let last = null;
  return page.characters
    .map(character => {
      const { code, box, isAfterGap, text } = character;
      if (code <= 32) return ' ';
      if (!own.has(character)) return '';
      const isApart = isAfterGap || (last && last.text !== text && box[0] < last.box[0]);
      last = character;
      return (isApart ? ' ' : '') + String.fromCodePoint(code);
    })
    .join('');
};

/** Whether the old text can be taken out: the page itself draws no other text that could move. */
const canGo = ({ texts }) =>
  texts.every(({ isInvisible, key }) => isInvisible && !key.includes('/'));

/** Whether the new reading has more words that make sense, and lost no text. */
function isBetter(read, page, characters) {
  if (!((read.confidence ?? 0) >= SURE_PAGE)) return false;
  const fresh = textIn(read.lines);
  if (plain(fresh).length < LEAST_KEPT * characters.length) return false;
  return oddWordsOf(fresh).share < oddWordsOf(oldTextOf(page, characters)).share;
}

/**
 * Finds pages with an old text layer, and reads them again where somebody can.
 *
 * @param {Object[]} pages - From `readDocument`.
 * @param {(page: Object, at: number, total: number) => Promise<Object|null>} [read] - `readScan` for
 *   one page, of so many.
 * @returns {Promise<{ scans: Object[], doubtful: number[], checked: number[] }>} `scans`: new readings
 *   that take the place of the old text. `doubtful`: pages for a person. `checked`: pages whose old
 *   text is right.
 */
export async function checkOldLayers(pages, read) {
  const result = { scans: [], doubtful: [], checked: [] };
  const layers = pages.flatMap(page => {
    const layer = oldLayerOf(page);
    return layer ? [{ page, ...layer }] : [];
  });
  for (const [at, { page, characters, isUnseen }] of layers.entries()) {
    const found = await read?.(page, at, layers.length);
    const { letters, missing, share } = found?.lines?.length
      ? compareReadings({ ...found, turn: found.turn ?? page.rotation / 90 }, characters)
      : { letters: 0 };
    if (letters < FEWEST_COMPARED) {
      // Nothing says that the text is right. White letters on a photo mostly are the real text.
      if (isUnseen) result.doubtful.push(page.index);
      continue;
    }
    if (share <= (isUnseen ? MOST_WRONG : MOST_WRONG_WHITE) && missing <= MOST_MISSING * letters) {
      result.checked.push(page.index);
      continue;
    }
    result.doubtful.push(page.index);
    if (!canGo(page) || !isBetter(found, page, characters)) continue;
    const old = new Set(characters);
    const scan = scanOf(found, {
      ...page,
      characters: page.characters.filter(character => !old.has(character))
    });
    if (scan) result.scans.push({ ...scan, instead: page.texts.map(({ key }) => Number(key)) });
  }
  return result;
}
