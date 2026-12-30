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
import { sideBySide } from './sideBySide.js';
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

/**
 * A strip of each page is read first, which mostly is enough to see that the old text is good. So
 * many letters are in it, of which so many must be compared.
 */
const PART_LETTERS = 600;
const PART_COMPARED = 200;
const LARGEST_PART = 0.6;
/** Of a file with more old pages, strips of so many are read first, spread over the file. */
const SAMPLE = 8;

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

/**
 * The strip in the middle of a page that holds enough of its letters, for an upright page.
 *
 * @returns {{ low: number, high: number, bottom: number, top: number }|null} The letters between
 *   `low` and `high` are compared. What is drawn goes from `bottom` to `top`, so no line is cut.
 *   Null when the strip saves nothing.
 */
export function partOf({ rotation, pageBox }, characters) {
  if (rotation || characters.length * LARGEST_PART < PART_LETTERS) return null;
  const heights = characters.map(({ box }) => (box[1] + box[3]) / 2).sort((a, b) => a - b);
  const from = (heights.length - PART_LETTERS) >> 1;
  const [low, high] = [heights[from], heights[from + PART_LETTERS - 1]];
  const line = 3 * middle(characters.map(({ box }) => box[3] - box[1]));
  const part = {
    low,
    high,
    bottom: Math.max(pageBox[1], low - line),
    top: Math.min(pageBox[3], high + line)
  };
  return part.top - part.bottom <= LARGEST_PART * (pageBox[3] - pageBox[1]) ? part : null;
}

/** How well the old text agrees with a reading of the page, or of a part of it. */
function agreementOf(found, { page, characters }, part) {
  const lines = (found?.lines ?? []).filter(({ words }) => {
    const height = middle(words.map(({ box }) => (box[1] + box[3]) / 2));
    return !part || (height >= part.low && height <= part.high);
  });
  if (!lines.length) return { letters: 0, missing: 0, share: 0 };
  return compareReadings({ lines, turn: found.turn ?? page.rotation / 90 }, characters);
}

const limitOf = ({ isUnseen }) => (isUnseen ? MOST_WRONG : MOST_WRONG_WHITE);

const isRight = ({ letters, missing, share }, layer) =>
  share <= limitOf(layer) && missing <= MOST_MISSING * letters;

/** Whether so few errors in so many letters are no luck: the true share is hardly above the limit. */
const isSureOf = (wrong, compared, limit) =>
  compared >= PART_COMPARED && wrong + 1 + 2 * Math.sqrt(wrong + 1) <= limit * compared;

/**
 * Finds the pages whose old text is good for sure from strips of them.
 *
 * @returns {Promise<Array<'good'|'like-others'|null>>} For each page. `like-others`: it was not
 *   read, but all pages of the sample are good. Null: the whole page must be read.
 */
async function judgeParts(layers, read, atOnce) {
  const strips = new Map();
  const readStrips = async wanted => {
    const found = await sideBySide(wanted, atOnce, async at => {
      const part = partOf(layers[at].page, layers[at].characters);
      if (!part) return null;
      const own = agreementOf(
        await read(layers[at].page, at, layers.length, part),
        layers[at],
        part
      );
      const compared = own.letters - own.missing;
      return { compared, wrong: own.share * compared, isRight: isRight(own, layers[at]) };
    });
    wanted.forEach((at, index) => strips.set(at, found[index]));
  };
  // One program made the text of all pages, so good pages speak for each other.
  const areAllGood = () => {
    const all = [...strips.values()];
    if (!all.every(strip => strip?.isRight && strip.compared)) return false;
    const sum = key => all.reduce((total, strip) => total + strip[key], 0);
    return isSureOf(sum('wrong'), sum('compared'), Math.min(...layers.map(limitOf)));
  };
  const places = layers.map((_, at) => at);
  const step = (layers.length - 1) / (SAMPLE - 1);
  const sample = step > 1 ? places.slice(0, SAMPLE).map(at => Math.round(at * step)) : places;
  await readStrips(sample);
  if (!areAllGood()) await readStrips(places.filter(at => !strips.has(at)));
  const isFileGood = areAllGood();
  return places.map(at => {
    if (!strips.has(at)) return 'like-others';
    const { isRight: isOwnRight, wrong, compared } = strips.get(at) ?? {};
    if (isFileGood) return 'good';
    return isOwnRight && isSureOf(wrong, compared, limitOf(layers[at])) ? 'good' : null;
  });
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
 * @param {(page: Object, at: number, total: number, part?: Object) => Promise<Object|null>} [read] -
 *   `readScan` for one page, of so many, or for a part of it.
 * @param {number} [atOnce] - So many pages are read side by side.
 * @returns {Promise<{ scans: Object[], doubtful: number[], checked: number[] }>} `scans`: new readings
 *   that take the place of the old text. `doubtful`: pages for a person. `checked`: pages whose old
 *   text is right. Pages that were not read because all others are good are in none of them.
 */
export async function checkOldLayers(pages, read = async () => null, atOnce = 1) {
  const result = { scans: [], doubtful: [], checked: [] };
  const layers = pages.flatMap(page => {
    const layer = oldLayerOf(page);
    return layer ? [{ page, ...layer }] : [];
  });
  // First all the strips and then the whole pages, so that every run asks in the same order.
  const verdicts = await judgeParts(layers, read, atOnce);
  const readings = await sideBySide(layers, atOnce, async ({ page }, at) =>
    verdicts[at] ? null : read(page, at, layers.length)
  );
  for (const [at, layer] of layers.entries()) {
    const { page, characters, isUnseen } = layer;
    if (verdicts[at]) {
      if (verdicts[at] === 'good') result.checked.push(page.index);
      continue;
    }
    const found = readings[at];
    const agreement = agreementOf(found, layer);
    if (agreement.letters < FEWEST_COMPARED) {
      // Nothing says that the text is right. White letters on a photo mostly are the real text.
      if (isUnseen) result.doubtful.push(page.index);
      continue;
    }
    if (isRight(agreement, layer)) {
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
