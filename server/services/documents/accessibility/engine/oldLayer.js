// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tests the text that somebody's text recognition put on a scanned page long
 * ago. It cannot be seen, so nobody notices its errors, but it is what a screen
 * reader reads out. The page is read again and both texts are compared.
 *
 * @module services/documents/accessibility/engine/oldLayer
 */
import { isOddWord, oddWordsOf } from './fonts/wordTest.js';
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
/** The sign of a paragraph is hardly ever seen where there is none, and never read as a sure one. */
const SURE_SIGN = 50;
/** So many letters must be compared for an answer. */
const FEWEST_COMPARED = 40;
/** The page is read well when this share of the letters agrees. A good old text has under 1 % others. */
const MOST_WRONG = 0.02;
/** The same where the letters can be seen, and the photo behind them makes reading harder. */
const MOST_WRONG_WHITE = 0.05;
/** Letters the old text does not have at all, such as those of a logo. */
const MOST_MISSING = 0.25;
/** Numbers and signs of paragraphs, of 100. One wrong digit makes a number useless. */
const MOST_WRONG_NUMBERS = 0.04;
/** What the new reading needs to take the place of the old text. */
const SURE_PAGE = 80;
const FEWEST_MENDED = 2;
/** Two words are the same piece of a line when neither is much shorter than the other. */
const SAME_PIECE = 0.75;
/** With fewer odd words, also the short words of the old text are worth keeping. */
const FEW_ODD = 0.25;

/**
 * A strip of each page is read first, which mostly is enough to see that the old text is good. So
 * many letters are in it, of which so many must be compared.
 */
const PART_LETTERS = 600;
const PART_COMPARED = 200;
const LARGEST_PART = 0.6;
/** Of a file with more old pages, strips of so many are read first, spread over the file. */
const SAMPLE = 8;

/**
 * Old text with so few letters in words and numbers was read out of a map or a photo: `:/ \\ I ;1`.
 * Such pages have 0 to 10 % of them, other old texts have 70 % and more.
 */
const LEAST_SENSE = 0.35;
const A_WORD = /^\p{L}[\p{L}\-/.'’]+\p{L}$/u;
const A_NUMBER = /^[\d.,:/-]*\d[\d.,:/-]*$/;

/** Strips of a page that are read once more, to settle numbers that the two texts read differently. */
const MOST_STRIPS = 12;
/** An old text that lacks no more than this share of the letters has all words of its page. */
const FEW_UNSEEN = 0.03;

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
 * @returns {{ characters: Object[], starts: Set<Object>, isUnseen: boolean }|null} Null when most of
 *   the text is drawn. `starts`: the letters behind a space. `isUnseen`: it cannot be seen for sure. Without it, white letters may stand on a photo.
 */
export function oldLayerOf(page) {
  const pictures = page.shapes.filter(({ isPicture }) => isPicture);
  if (!pictures.length) return null;
  const area = sizeOf(page.pageBox);
  const walls = pictures.filter(({ box }) => sizeOf(box) >= WHOLE_PAGE * area);
  const isLetter = ({ code }) => (code > 32 && code !== 160) || isHyphen(code);
  const letters = page.characters.filter(isLetter);
  if (letters.length < LEAST_LETTERS) return null;
  const starts = new Set(
    page.characters.filter((own, at, all) => isLetter(own) && at && !isLetter(all[at - 1]))
  );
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
  if (unseen.length >= MOSTLY * letters.length)
    return { characters: letters, starts, isUnseen: true };
  const both = unseen.length + white.length;
  const isLayer = both >= LEAST_WHITE && both >= NEARLY_ALL * letters.length;
  return isLayer ? { characters: letters, starts, isUnseen: false } : null;
}

/** A hyphen at the end of a line has codes of its own. */
const isHyphen = code => [2, 0xad, 0x2010, 0x2011].includes(code);
const signOf = ({ code }) => (isHyphen(code) ? '-' : String.fromCodePoint(code));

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

const isSureWord = ({ text, confidence = 100 }) =>
  confidence >= (text.includes('§') ? SURE_SIGN : SURE);

/** Numbers and signs without a letter are no odd words. */
const isOdd = text => /[\p{L}\ufffd]/u.test(text) && isOddWord(text);

/** The digits of a word and its signs of paragraphs. */
const numbersIn = text => text.normalize('NFKC').replace(/[^\p{Nd}§]/gu, '');

/** The words of the old text, as `{ text, box }` seen along the text. */
function oldWordsOf({ characters, starts }, turn) {
  const words = [];
  let last = null;
  for (const character of characters) {
    const { box: placed, isAfterGap, text } = character;
    const box = alongText(placed, turn);
    const size = box[3] - box[1];
    const isNext =
      last &&
      !isAfterGap &&
      !starts.has(character) &&
      Math.abs(box[1] + box[3] - last.box[1] - last.box[3]) < size &&
      box[0] - last.box[2] < 0.3 * size &&
      box[0] > last.box[0] - 0.3 * size &&
      (last.text === text || box[0] - last.box[2] < 0.1 * size);
    if (!isNext) words.push({ text: '', box });
    const word = words.at(-1);
    word.text += signOf(character);
    word.box = [0, 1, 2, 3].map(at => (at < 2 ? Math.min : Math.max)(word.box[at], box[at]));
    last = { box, text };
  }
  // A shadow is the same word once more.
  const seen = new Set();
  return words.filter(({ text, box }) => {
    const places = [0, 1].map(
      dx => `${text} ${Math.round(box[0] / 4) + dx} ${Math.round(box[1] / 4)}`
    );
    const isShadow = places.some(place => seen.has(place));
    places.forEach(place => seen.add(place));
    return !isShadow;
  });
}

/** Finds the old words that stand where a word was read. */
function finderOf(olds) {
  const byHeight = [...olds].sort((a, b) => a.box[1] + a.box[3] - b.box[1] - b.box[3]);
  const heightOf = ({ box }) => (box[1] + box[3]) / 2;
  return ([from, low, to, high]) => {
    let at = 0;
    for (let end = byHeight.length; at < end;) {
      const half = (at + end) >> 1;
      if (heightOf(byHeight[half]) < low) at = half + 1;
      else end = half;
    }
    const found = [];
    for (; at < byHeight.length && heightOf(byHeight[at]) <= high; at += 1) {
      const { box } = byHeight[at];
      const shared = Math.min(to, box[2]) - Math.max(from, box[0]);
      if (shared > 0.5 * Math.min(to - from, box[2] - box[0])) found.push(byHeight[at]);
    }
    return found.sort((a, b) => a.box[0] - b.box[0]);
  };
}

/** Whether words of both texts are the same piece of the line, and not a part of a longer one. */
function isSamePiece(box, olds) {
  const old = Math.max(...olds.map(own => own.box[2])) - Math.min(...olds.map(own => own.box[0]));
  const share = (box[2] - box[0]) / old;
  return share > SAME_PIECE && share < 1 / SAME_PIECE;
}

/**
 * Compares the old text with a new reading, line by line.
 *
 * @param {{ lines: Array<{ words: Array<{ text: string, box: number[], confidence?: number }> }>,
 *   turn?: number }} read
 * @param {Object[]} characters - Of the old text.
 * @param {Set<Object>} [starts] - Those that begin a word, as far as the file says it.
 * @returns {{ letters: number, missing: number, share: number, numbers: number,
 *   wrongNumbers: number }} `letters`: how many the new reading is sure of. `share`: how many of those
 *   that both have are different. `numbers`: words with digits or signs of paragraphs that both have.
 */
export function compareReadings(read, characters, starts = new Set()) {
  const turn = (read.turn ?? 0) % 4;
  const places = characters.map(({ code, box }) => {
    const [from, low, to, high] = alongText(box, turn);
    return { text: String.fromCodePoint(code), u: (from + to) / 2, v: (low + high) / 2 };
  });
  let [letters, wrong, missing] = [0, 0, 0];
  let [numbers, wrongNumbers] = [0, 0];
  const oldAt = finderOf(oldWordsOf({ characters, starts }, turn));
  for (const { words } of read.lines) {
    for (const word of words) {
      const { text, box } = word;
      if (!isSureWord(word) || !numbersIn(text)) continue;
      const place = alongText(box, turn);
      const own = oldAt(place);
      if (!own.length || !isSamePiece(place, own)) continue;
      numbers += 1;
      if (numbersIn(own.map(each => each.text).join('')) !== numbersIn(text)) wrongNumbers += 1;
    }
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
  return { letters, missing, share: compared > 0 ? wrong / compared : 0, numbers, wrongNumbers };
}

/** A number as it is compared: its digits, the marks between them and signs of paragraphs. */
const numberOf = text =>
  (
    text
      .normalize('NFKC')
      .replace(/(\p{Nd})\s*([.,])\s*(?=\p{Nd})/gu, '$1$2')
      .match(/§+|\p{Nd}+(?:[.,]\p{Nd}+)*/gu) || []
  )
    .map(part => (part.startsWith('§') ? '§' : part.replaceAll(',', '.')))
    .join('');
const digitsIn = text => text.replace(/\P{Nd}/gu, '');
/** Letters that recognitions take for digits and the other way round. */
const LIKE_DIGITS = { o: '0', l: '1', i: '1', t: '1', '|': '1', g: '9', s: '5', b: '8', z: '2' };
const asDigits = text =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[olit|gsbz]/g, letter => LIKE_DIGITS[letter])
    .replace(/[^\p{L}\p{Nd}§]/gu, '');
/** What is read where a sign of a paragraph stands, by data that do not know it. */
const AS_LAW = /^[^\p{L}\p{N}]*(?:[85$S]{1,2}|§+)[^\p{L}\p{N}]*$/u;
const isLaw = text => /§/.test(text) && AS_LAW.test(text);

/** Whether both are the same number, one of them with letters in it or with a badly read `§`. */
function isSameNumber(old, now) {
  if (numberOf(old) === numberOf(now)) return true;
  if ((isLaw(old) && AS_LAW.test(now)) || (isLaw(now) && AS_LAW.test(old))) return true;
  const isMixed = text => /\p{L}/u.test(text);
  const [was, is] = [asDigits(old), asDigits(now)];
  return was === is && isMixed(old) !== isMixed(now);
}

/**
 * What lies over each other in two texts, which part their words each in its own way.
 *
 * @returns {Array<{ olds: Object[], news: Object[] }>} From left to right. One of them can be empty.
 */
function groupsOf(olds, news) {
  const oldAt = finderOf(olds);
  const groupOf = new Map();
  for (const word of news) {
    const own = { olds: new Set(oldAt(word.box)), news: [word] };
    for (const group of new Set([...own.olds].map(old => groupOf.get(old)).filter(Boolean))) {
      group.olds.forEach(old => own.olds.add(old));
      own.news.push(...group.news);
    }
    own.olds.forEach(old => groupOf.set(old, own));
    if (!own.olds.size) groupOf.set(word, own);
  }
  for (const old of olds)
    if (!groupOf.has(old)) groupOf.set(old, { olds: new Set([old]), news: [] });
  const inOrder = words => [...words].sort((a, b) => a.box[0] - b.box[0]);
  return [...new Set(groupOf.values())].map(group => ({
    olds: inOrder(group.olds),
    news: inOrder(group.news)
  }));
}

/**
 * Compares the numbers of both texts one by one. A wrong digit sounds as right as a right one, so each
 * number counts that the new reading does not confirm, also when it has seen nothing there: a date
 * written by hand.
 *
 * @param {Object} read - As in `compareReadings`.
 * @param {{ characters: Object[], starts: Set<Object> }} layer - From `oldLayerOf`.
 * @param {number} turn
 * @returns {Array<{ old: string, now: string, box: number[], boxes: number[][] }>} The numbers that
 *   differ, seen along the text. `boxes`: of all words of both texts there.
 */
export function unprovenNumbers(read, layer, turn) {
  const olds = oldWordsOf(layer, turn);
  const news = read.lines.flatMap(({ words }) =>
    words.map(word => ({ ...word, box: alongText(word.box, turn) }))
  );
  const textOf = words => words.map(({ text }) => text).join(' ');
  return groupsOf(olds, news).flatMap(({ olds: before, news: after }) => {
    const now = textOf(after);
    const old = textOf(before);
    // Two readings that do not know of each other and agree are right, however unsure one of them is.
    if (isSameNumber(old, now)) return [];
    const [was, is] = [old, now].map(numberOf);
    // A single digit that only one of them has is mostly a raised number or a stroke.
    const isLost = !was || !is;
    if (isLost && digitsIn(was + is).length < 2) return [];
    // Only the new reading has it, and is not sure: it is not said.
    if (!was && !after.every(isSureWord)) return [];
    const boxes = [...before, ...after].map(({ box }) => box);
    return [{ old, now, box: (before[0] || after[0]).box, boxes }];
  });
}

/**
 * Looks at such numbers once more, each in a strip of its own. Two of three readings that agree
 * settle it.
 *
 * @returns {Promise<{ settled: Map<string, 'old'|'new'>, open: number }>} `settled`: by the boxes of
 *   the words. `open`: how many numbers nobody can be sure of.
 */
async function settleNumbers(items, { page }, turn, readStrip) {
  const settled = new Map();
  const strips = [];
  for (const item of [...items].sort((a, b) => a.box[1] - b.box[1])) {
    const [, low, , high] = item.box;
    const room = 0.8 * Math.min(20, Math.max(6, high - low));
    const last = strips.at(-1);
    if (last && low - room < last.top) {
      last.top = Math.max(last.top, high + room);
      last.items.push(item);
    } else strips.push({ bottom: low - room, top: high + room, items: [item] });
  }
  let open = 0;
  for (const [at, { bottom, top, items: own }] of strips.entries()) {
    const found =
      turn || page.rotation || at >= MOST_STRIPS ? null : await readStrip({ bottom, top });
    const wordsAt = finderOf((found?.lines ?? []).flatMap(({ words }) => words));
    for (const { old, now, boxes } of own) {
      const all = (side, pick) => pick(...boxes.map(box => box[side]));
      const place = [all(0, Math.min), all(1, Math.min), all(2, Math.max), all(3, Math.max)];
      const third = wordsAt(place)
        .map(({ text }) => text)
        .join(' ');
      const hasNumber = /\p{Nd}|§/u.test(third);
      const said = hasNumber && isSameNumber(third, now) ? 'new' : 'old';
      // The same program loses the same comma twice.
      const isProven = said === 'new' ? betterNumber(old, now) !== 'old' : isSameNumber(third, old);
      if (!hasNumber || !isProven) open += 1;
      else for (const each of boxes) settled.set(each.join(), said);
    }
  }
  return { settled, open };
}

/** Which of two readings of one number is right by their signs alone, or null. */
function betterNumber(old, now) {
  if (isLaw(old) !== isLaw(now) && AS_LAW.test(old) && AS_LAW.test(now)) {
    return isLaw(old) ? 'old' : 'new';
  }
  const isMixed = text => /\p{L}/u.test(text) && /\p{Nd}/u.test(text);
  if (asDigits(old) !== asDigits(now)) return null;
  if (isMixed(old) !== isMixed(now)) return isMixed(old) ? 'new' : 'old';
  // A comma is lost much more often than seen where there is none.
  const marksIn = text => (numberOf(text).match(/\./g) || []).length;
  if (marksIn(old) !== marksIn(now)) return marksIn(old) > marksIn(now) ? 'old' : 'new';
  return null;
}

/**
 * The strip of an upright page that holds enough of its letters, with as many numbers as possible:
 * their errors do the most harm. Without numbers it is in the middle.
 *
 * @returns {{ low: number, high: number, bottom: number, top: number }|null} The letters between
 *   `low` and `high` are compared. What is drawn goes from `bottom` to `top`, so no line is cut.
 *   Null when the strip saves nothing.
 */
export function partOf({ rotation, pageBox }, characters) {
  if (rotation || characters.length * LARGEST_PART < PART_LETTERS) return null;
  const placed = characters
    .map(({ box, code }) => ({
      height: (box[1] + box[3]) / 2,
      isNumber: /[\p{Nd}§]/u.test(String.fromCodePoint(code)) ? 1 : 0
    }))
    .sort((a, b) => a.height - b.height);
  const last = placed.length - PART_LETTERS;
  const half = last >> 1;
  let count = placed.slice(0, PART_LETTERS).reduce((sum, { isNumber }) => sum + isNumber, 0);
  let [from, most] = [0, count];
  for (let at = 1; at <= last; at += 1) {
    count += placed[at + PART_LETTERS - 1].isNumber - placed[at - 1].isNumber;
    if (count > most || (count === most && Math.abs(at - half) < Math.abs(from - half))) {
      [from, most] = [at, count];
    }
  }
  const [low, high] = [placed[from].height, placed[from + PART_LETTERS - 1].height];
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
function agreementOf(found, { page, characters, starts }, part) {
  const lines = (found?.lines ?? []).filter(({ words }) => {
    const height = middle(words.map(({ box }) => (box[1] + box[3]) / 2));
    return !part || (height >= part.low && height <= part.high);
  });
  if (!lines.length) return { letters: 0, missing: 0, share: 0, numbers: 0, wrongNumbers: 0 };
  return compareReadings({ lines, turn: found.turn ?? page.rotation / 90 }, characters, starts);
}

const limitOf = ({ isUnseen }) => (isUnseen ? MOST_WRONG : MOST_WRONG_WHITE);

/** One wrong number can be an error of the new reading. */
const hasRightNumbers = ({ numbers, wrongNumbers }) =>
  wrongNumbers <= 1 + MOST_WRONG_NUMBERS * numbers;

const isRight = ({ letters, missing, share, ...numbers }, layer) =>
  share <= limitOf(layer) && missing <= MOST_MISSING * letters && hasRightNumbers(numbers);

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
      return { ...own, compared, wrong: own.share * compared, isRight: isRight(own, layers[at]) };
    });
    wanted.forEach((at, index) => strips.set(at, found[index]));
  };
  // One program made the text of all pages, so good pages speak for each other.
  const areAllGood = () => {
    const all = [...strips.values()];
    if (!all.every(strip => strip?.isRight && strip.compared)) return false;
    const sum = key => all.reduce((total, strip) => total + strip[key], 0);
    const numbers = { numbers: sum('numbers'), wrongNumbers: sum('wrongNumbers') };
    const limit = Math.min(...layers.map(limitOf));
    return isSureOf(sum('wrong'), sum('compared'), limit) && hasRightNumbers(numbers);
  };
  const places = layers.map((_, at) => at);
  const step = (layers.length - 1) / (SAMPLE - 1);
  const sample = step > 1 ? places.slice(0, SAMPLE).map(at => Math.round(at * step)) : places;
  await readStrips(sample);
  if (!areAllGood()) {
    // Where most of the sample is wrong, the other pages are read as a whole at once.
    const wrong = sample.filter(at => strips.get(at)?.wrong && !strips.get(at).isRight);
    const isBad = 2 * wrong.length > sample.length;
    if (!isBad) await readStrips(places.filter(at => !strips.has(at)));
  }
  const isFileGood = areAllGood();
  return places.map(at => {
    if (!strips.has(at)) return isFileGood ? 'like-others' : null;
    const strip = strips.get(at) ?? {};
    const { isRight: isOwnRight, wrong, compared, numbers, wrongNumbers } = strip;
    if (isFileGood) return 'good';
    const isExact = wrongNumbers <= MOST_WRONG_NUMBERS * numbers;
    return isOwnRight && isExact && isSureOf(wrong, compared, limitOf(layers[at])) ? 'good' : null;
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
      if (code <= 32 && !isHyphen(code)) return ' ';
      if (!own.has(character)) return '';
      const isApart = isAfterGap || (last && last.text !== text && box[0] < last.box[0]);
      last = character;
      return (isApart ? ' ' : '') + signOf(character);
    })
    .join('');
};

/** Whether the old text can be taken out: the page itself draws no other text that could move. */
const canGo = ({ texts }) =>
  texts.every(({ isInvisible, key }) => isInvisible && !key.includes('/'));

/**
 * The best of both texts, word by word: what the new reading is sure of, and the old words where it is
 * not or has seen nothing.
 *
 * @param {Object} read - As in `compareReadings`.
 * @param {{ characters: Object[], starts: Set<Object> }} layer - From `oldLayerOf`.
 * @param {number} turn
 * @param {Map<string, 'old'|'new'>} [settled] - Numbers a third reading was asked about.
 * @returns {{ lines: Object[], mended: number, changed: number }} `mended`: how many words are better
 *   now for sure. `changed`: how many are others.
 */
export function bestOfBoth(read, layer, turn, settled = new Map()) {
  const olds = oldWordsOf(layer, turn);
  const oldAt = finderOf(olds);
  const news = read.lines.flatMap(({ words }) =>
    words.map(word => ({ word, text: word.text, box: alongText(word.box, turn) }))
  );
  const lettersOf = words => words.flatMap(({ text }) => plain(text)).join('');
  // The same letters with other gaps: the gaps of an old text are often wrong.
  const parted = new Set(
    groupsOf(olds, news)
      .filter(({ olds: own, news: all }) => own.length + all.length > 2)
      .filter(({ olds: own, news: all }) => lettersOf(own) === lettersOf(all))
      .filter(({ news: all }) => all.every(({ word }) => isSureWord(word) || !/\d/.test(word.text)))
      .flatMap(({ news: all }) => all.map(({ word }) => word))
  );
  const sure = news.filter(({ word }) => isSureWord(word));
  const unseen = sure.filter(({ box }) => !oldAt(box).length);
  const isComplete = lettersOf(unseen).length <= FEW_UNSEEN * lettersOf(sure).length;
  const used = new Set();
  const said = new Set();
  let [mended, changed] = [0, 0];
  const isGood = oddWordsOf(olds.map(({ text }) => text).join(' ')).share < FEW_ODD;
  /** A narrow sign often stands beside its place in an old text. */
  const besideOf = ({ text }, [from, low, to, high]) =>
    olds.find(other => {
      const [left, bottom, right, top] = other.box;
      const isNear = Math.abs(left + right - from - to) < 2 * (high - low);
      const isLevel = bottom < (low + high) / 2 && top > (low + high) / 2;
      if (used.has(other) || !isNear || !isLevel) return false;
      return other.text === text || (isLaw(text) && AS_LAW.test(other.text));
    });
  const placed = ({ text, box }) => ({ text, box: alongText(box, (4 - turn) % 4) });
  const chosen = (word, at, line) => {
    const place = alongText(word.box, turn);
    const own = oldAt(place);
    own.forEach(each => used.add(each));
    const old = own.map(({ text }) => text).join('');
    const isSure = isSureWord(word);
    if (!old) {
      const beside = besideOf(word, place);
      if (beside) {
        used.add(beside);
        return [word];
      }
      // What a good text does not have is often a stroke, a hole or a logo, if it has all the rest.
      const isWord = plain(word.text).length > 1 || /^(?:§+|\d[.)])$/.test(word.text);
      if (isGood && isComplete && !(isSure && isWord && !isOdd(word.text))) return [];
      if (isSure && plain(word.text).length > 1) [mended, changed] = [mended + 1, changed + 1];
      return [word];
    }
    if (parted.has(word)) return [word];
    const isSame = plain(old).join('') === plain(word.text).join('');
    const isOldFine = plain(old).length > 0 && !own.some(({ text }) => isOdd(text));
    const isWhole = !isSame && isSamePiece(place, own);
    // Where only the signs around a word differ, those of the old text are mostly the right ones.
    const better = settled.get(place.join()) ?? (own.length === 1 && betterNumber(old, word.text));
    const isNewFine =
      better !== 'old' &&
      (better === 'new' || (isSure && !(isOldFine && (isOdd(word.text) || !isWhole))));
    const isUnreadable = isSame && isSure && own.some(({ text }) => text.includes('\ufffd'));
    if (isNewFine || isUnreadable || (!isOldFine && better !== 'old')) {
      if (!isSame || isUnreadable) changed += 1;
      if (isNewFine && (!isOldFine || numbersIn(old) !== numbersIn(word.text))) mended += 1;
      return [word];
    }
    const open = own.filter(each => !said.has(each));
    open.forEach(each => said.add(each));
    // The boxes of an old text are as high as its font, those of a reading as its letters.
    const kept = open.map(({ text, box }) => {
      if (own.length === 1 && isSame) return placed({ text, box: place });
      // Something written by hand is higher than its line.
      const isLevel = place[3] - place[1] < 1.3 * (box[3] - box[1]);
      return placed({ text, box: isLevel ? [box[0], place[1], box[2], place[3]] : box });
    });
    // Old programs leave out the hyphen at the end of a line.
    const isParted = isSame && at === line.length - 1 && /\p{L}-$/u.test(word.text);
    if (isParted && /\p{L}$/u.test(kept.at(-1)?.text)) kept.at(-1).text += '-';
    return kept;
  };
  const lines = read.lines
    .map(({ words }) => ({ words: words.flatMap(chosen) }))
    .filter(({ words }) => words.length);
  // Words the new reading has not seen, unless they look like the grain of the picture.
  const taken = lines.flatMap(({ words }) => words.map(({ box }) => alongText(box, turn)));
  const isFree = ([from, low, to, high]) =>
    !taken.some(box => isInside(box, (from + to) / 2, (low + high) / 2));
  let last = null;
  for (const word of olds) {
    const isWord = isGood || plain(word.text).length > 2 || /^\d+[.,]?\d*$/.test(word.text);
    if (
      used.has(word) ||
      !isWord ||
      (isGood ? word.text.includes('\ufffd') : isOdd(word.text)) ||
      !isFree(word.box)
    ) {
      last = null;
      continue;
    }
    const [from, low, , high] = word.box;
    const nexts = taken.filter(
      box => box[0] > from && box[1] < (low + high) / 2 && box[3] > (low + high) / 2
    );
    // Its box may reach into the next word, and both would be one.
    const to = Math.min(word.box[2], ...nexts.map(box => box[0] - 0.2 * (high - low)));
    const own = placed({ text: word.text, box: [from, low, Math.max(to, from + 1), high] });
    const isNext = last && Math.abs(last.box[1] - word.box[1]) < 3 && word.box[0] > last.box[0];
    if (isNext) lines.at(-1).words.push(own);
    else lines.push({ words: [own] });
    taken.push(word.box);
    last = word;
  }
  return { lines, mended, changed };
}

/** Whether the old text is mostly signs that are no words. Nobody should have to hear them. */
export function isNonsense({ page, characters }) {
  const tokens = oldTextOf(page, characters).split(/\s+/).filter(Boolean);
  let [all, sense] = [0, 0];
  for (const token of tokens) {
    const word = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const isNumber = word.length > 1 && A_NUMBER.test(word);
    all += token.length;
    if (isNumber || (A_WORD.test(word) && !isOddWord(word))) sense += token.length;
  }
  return sense < LEAST_SENSE * all;
}

/** How the old text of a page goes. Where it cannot be taken out, it stays and is not read out. */
const without = ({ page, characters }) =>
  canGo(page)
    ? { instead: page.texts.map(({ key }) => Number(key)) }
    : { silent: [...new Set(characters.map(({ text }) => text.key))] };

/** What was read new on a page, without regard to its old text. */
function newTextOf(read, { page, characters }) {
  const old = new Set(characters);
  return scanOf(read, {
    ...page,
    characters: page.characters.filter(character => !old.has(character))
  });
}

/** The text that takes the place of the old one, or null when it would be no better. */
function mendedText(read, { page, characters, starts }, { settled, isGood }) {
  if (!((read.confidence ?? 0) >= SURE_PAGE)) return null;
  const layer = { characters, starts };
  const turn = (read.turn ?? page.rotation / 90) % 4;
  const { lines, mended, changed } = bestOfBoth(read, layer, turn, settled);
  if (isGood ? !changed : mended < FEWEST_MENDED) return null;
  // Parted in the same way, or words that stick together count as one.
  const before = oddWordsOf(textIn([{ words: oldWordsOf(layer, turn) }])).share;
  return oddWordsOf(textIn(lines)).share > before + 0.01 ? null : { ...read, lines };
}

/**
 * Finds pages with an old text layer, and reads them again where somebody can.
 *
 * @param {Object[]} pages - From `readDocument`.
 * @param {(page: Object, at: number, total: number, part?: Object) => Promise<Object|null>} [read] -
 *   `readScan` for one page, of so many, or for a part of it.
 * @param {number} [atOnce] - So many pages are read side by side.
 * @param {Set<number>} [skipped] - Pages that `read` left out because the file took too long.
 * @param {Function} [readScan] - The same as `read` without its limits, for pages whose old text says
 *   nothing: they are only pictures.
 * @returns {Promise<{ scans: Object[], doubtful: number[], checked: number[],
 *   unsureNumbers: number[] }>} `scans`: new readings that take the place of the old text, without
 *   `lines` where there is only a picture, and `isProven` where only single words of a good text are
 *   better now. `doubtful`: pages for a person. `checked`: pages whose old text is right. Pages that
 *   were not read because all others are good are in none of them. `unsureNumbers`: pages with
 *   numbers that the old and the new reading see differently.
 */
export async function checkOldLayers(
  pages,
  read = async () => null,
  atOnce = 1,
  skipped = new Set(),
  readScan = read
) {
  const result = { scans: [], doubtful: [], checked: [], unsureNumbers: [] };
  const layers = pages.flatMap(page => {
    const layer = oldLayerOf(page);
    return layer ? [{ page, ...layer }] : [];
  });
  // Nothing in such a text can be compared. Its pages say nothing about the others either.
  const senseless = layers.filter(layer => layer.isUnseen && isNonsense(layer));
  const others = layers.filter(layer => !senseless.includes(layer));
  // First all the strips and then the whole pages, so that every run asks in the same order.
  // A few pages from an old recognition are read as a whole at once: each may have wrong numbers.
  const areFew = others.filter(({ isUnseen }) => isUnseen).length <= SAMPLE;
  const inParts = others.filter(({ isUnseen }) => !(isUnseen && areFew));
  const judged = await judgeParts(inParts, read, atOnce);
  const verdicts = layers.map(layer => judged[inParts.indexOf(layer)] ?? null);
  const readings = [];
  const numbers = [];
  const readAll = wanted =>
    sideBySide(wanted, atOnce, async at => {
      const layer = layers[at];
      const isSenseless = senseless.includes(layer);
      const look = part =>
        (isSenseless ? readScan : read)(layer.page, at, layers.length, ...(part ? [part] : []));
      const found = (readings[at] = await look());
      if (!layer.isUnseen || isSenseless || !found?.lines?.length) return;
      const turn = (found.turn ?? layer.page.rotation / 90) % 4;
      const items = unprovenNumbers(found, layer, turn);
      numbers[at] = await settleNumbers(items, layer, turn, look);
    });
  const hasWrongNumbers = () =>
    numbers.some(own => own?.open || [...(own?.settled.values() ?? [])].includes('new'));
  const places = layers.map((_, at) => at);
  await readAll(places.filter(at => !verdicts[at]));
  // A good text can have a wrong number too. Where a sample has one, all the others are read, as
  // long as there is time.
  const good = places.filter(at => verdicts[at] && layers[at].isUnseen);
  const sample = good.filter(at => verdicts[at] === 'good').slice(0, SAMPLE);
  await readAll(sample);
  if (hasWrongNumbers()) await readAll(good.filter(at => !sample.includes(at)));
  for (const [at, layer] of layers.entries()) {
    const { page, isUnseen } = layer;
    const found = readings[at];
    const { settled, open = 0 } = numbers[at] ?? {};
    const isUnsure = settled
      ? open > 0
      : isUnseen && hasWrongNumbers() && /\d\d/.test(oldTextOf(page, layer.characters));
    if (isUnsure && !senseless.includes(layer)) result.unsureNumbers.push(page.index);
    if (verdicts[at] && !(isUnseen && found)) {
      if (verdicts[at] === 'good') result.checked.push(page.index);
      continue;
    }
    if (senseless.includes(layer)) {
      const empty = { page: page.index, turn: page.rotation / 90, lines: [] };
      result.scans.push({ ...(newTextOf(found, layer) ?? empty), ...without(layer) });
      continue;
    }
    const agreement = agreementOf(found, layer);
    if (agreement.letters < FEWEST_COMPARED) {
      // Nothing says that the text is right. White letters on a photo mostly are the real text.
      if (isUnseen || (!found && skipped.has(page.index))) result.doubtful.push(page.index);
      continue;
    }
    const isGood = verdicts[at] === 'good' || isRight(agreement, layer);
    result[isGood ? 'checked' : 'doubtful'].push(page.index);
    const best = isUnseen || !isGood ? mendedText(found, layer, { settled, isGood }) : null;
    const scan = best && newTextOf(best, layer);
    const isKnownWrong = [...(settled?.values() ?? [])].includes('new');
    if (!scan && isKnownWrong && !isUnsure) result.unsureNumbers.push(page.index);
    if (!scan) continue;
    // The numbers were compared here, and most words of a good page were read twice.
    if (isUnseen) delete scan.unsureNumbers;
    if (isGood) delete scan.isTextUnsure;
    result.scans.push({ ...scan, ...without(layer), ...(isGood ? { isProven: true } : {}) });
  }
  return result;
}
