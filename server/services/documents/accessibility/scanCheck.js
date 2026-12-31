// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A second look at what text recognition gets wrong most often on a scanned
 * page: numbers, the sign of a paragraph of a law, and short lines that stand
 * alone. Each is cut out and read again by itself with the data of the other
 * language, which was made independently and makes other mistakes.
 *
 * @module services/documents/accessibility/scanCheck
 */
import { cutOut, hasInk, inkRows, inkSpan, isPiece, roomBetweenDigits } from './scanPicture.js';

/** Recognition is this sure of a number that needs no second look, of 100. */
const NO_DOUBT = 95;
/** Two readings that agree count as this sure. */
const AGREED = 92;
/** A number that only one kind of data reads this way. It stays, and a person is told. */
const KEPT = 70;
const LEAST_KEPT = 60;
/** Second looks per page. One takes about 10 ms. */
const MOST_CHECKS = 1200;
/** Pieces of a number are this near, in the height of the line. */
const PIECE_GAP = 0.35;
/** The same where the point between the thousands was not seen. */
const THOUSANDS_GAP = 0.55;
/** A line that was missed is this high, in the usual height of a line, and this wide on the page. */
const LEAST_HEIGHT = 0.5;
const MOST_HEIGHT = 1.8;
const MOST_WIDTH = 0.4;
/** So many rows have a number in the same column. */
const LEAST_COLUMN = 3;

const heightOf = ({ y0, y1 }) => y1 - y0;
const middle = values => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
const digitsOf = text => text.replace(/\D/g, '');
const around = boxes => ({
  x0: Math.min(...boxes.map(({ x0 }) => x0)),
  y0: Math.min(...boxes.map(({ y0 }) => y0)),
  x1: Math.max(...boxes.map(({ x1 }) => x1)),
  y1: Math.max(...boxes.map(({ y1 }) => y1))
});

/** Digits with signs around them, but no letters: an amount, a date, a year, a file number. */
export const isNumber = text => digitsOf(text).length > 1 && !/\p{L}/u.test(text);
const AMOUNT = /^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$|^\d+(?:,\d{1,2})?$/;
/** Decimals behind a point although the thousands have points too: the comma was read as a point. */
const POINTS = /^((?:\d{1,3}(?:\.\d{3})*))[.,\s](\d\d)$/;

/** Where this share of a column has decimals, all of it has. */
const LEAST_AMOUNTS = 0.4;
const WITH_COMMA = /\d,\d{1,2}\D*$/;
/** A comma that was read as a point. */
const WITH_POINT = /^(\D*(?:\d{1,3}(?:\.\d{3})*|\d{4,}))\.(\d{1,2}\D*)$/;
const decimalsIn = text => /\d[.,](\d{1,2})\D*$/.exec(text)?.[1].length ?? 0;
const YEAR = /^\D*(19|20)\d\d\D*$/;

/** Numbers that end at the same place are one column. */
function columnsOf(numbers, usual) {
  const columns = [];
  for (const { line, word } of numbers) {
    const { x0, x1 } = word.bbox;
    let column = columns.find(({ right }) => Math.abs(right - x1) < 0.5 * usual);
    if (!column) columns.push((column = { right: x1, left: x0, lines: new Set(), words: [] }));
    column.left = Math.min(column.left, x0);
    column.lines.add(line);
    column.words.push(word);
  }
  return columns.filter(({ lines }) => lines.size >= LEAST_COLUMN);
}

/** What may stand behind a number: `25,-`, `50-`, `2026.`, `(3)`, `7,5%`. */
const TAIL = /[-–.,;:!?)%€"“/]*$/;

/** The best way to write digits two readings agree on, without the signs behind them. */
function spelled(readings) {
  const texts = readings.map(text => text.replace(/^[^\d(]+|\s/g, '').replace(/\D+$/, ''));
  const good = texts.find(text => AMOUNT.test(text) && /[.,]/.test(text));
  if (good) return good;
  const [first] = texts;
  const [, whole, decimals] = POINTS.exec(first) || [];
  return whole && whole.includes('.') ? `${whole},${decimals}` : first;
}

/** What a minus is read as. */
const LIKE_MINUS = /^[-–—„‚"“_~]/;

/**
 * Whether a minus stands before the digits: a flat stroke at half of their height. Where nothing was
 * read before the digits, it has to be longer than a speck.
 */
function hasMinus(picture, bbox, text) {
  const span = inkSpan(picture, bbox);
  if (!span) return false;
  const { x0, x1, y0, y1 } = span;
  const height = heightOf(bbox);
  const place = ((y0 + y1) / 2 - bbox.y0) / height;
  return (
    y1 - y0 < 0.3 * height &&
    x1 - x0 > (LIKE_MINUS.test(text) ? 0.12 : 0.2) * height &&
    place > 0.3 &&
    place < 0.75
  );
}

/** Where the last so many digits of a text begin. */
function placeBefore(text, behind) {
  let left = behind;
  let at = text.length;
  while (left && at > 0) {
    at -= 1;
    if (/\d/.test(text[at])) left -= 1;
  }
  return at;
}

/** Joins the pieces of a number that the grain of the paper divided. */
function joinPieces(words) {
  const joined = [];
  for (const word of words) {
    const before = joined.at(-1);
    const gap = before
      ? (word.bbox.x0 - before.bbox.x1) / Math.max(heightOf(word.bbox), heightOf(before.bbox))
      : Infinity;
    const isPiece =
      gap < PIECE_GAP && /^[-„‚]?[\d.,]+$/.test(before.text) && /^[\d.,]+$/.test(word.text);
    const isThousands =
      gap < THOUSANDS_GAP &&
      /^[-„‚]?\d{1,3}(\.\d{3})*\.?$/.test(before.text) &&
      /^\d{3}(\.\d{3})*([.,]\d\d)?€?$/.test(word.text) &&
      // `8 117` may be `§ 117`, or two cells of a table.
      (before.text.includes('.') || /[.,]/.test(word.text));
    if (!isPiece && !isThousands) {
      joined.push({ ...word });
      continue;
    }
    before.text += (isThousands && !before.text.endsWith('.') ? '.' : '') + word.text;
    before.confidence = Math.min(before.confidence, word.confidence, NO_DOUBT - 1);
    before.bbox = around([before.bbox, word.bbox]);
  }
  return joined;
}

/** `Abs. 1`, `Satz 2`, `Nr. 3`, `BGB`, `VwGO`: what stands behind the number of a paragraph of a law. */
export const LAW =
  /^(der|des|Abs|Absatz|Satz|Nr|Nrn|Buchst|ff?)\b|^[A-Z][A-Za-z]*[A-Z]+[A-Za-z]*\b/;
/** What the sign of a paragraph is read as. */
const LIKE_SECTION = '[85SsB$&]';
const SECTION_ALONE = new RegExp(`^\\(?${LIKE_SECTION}{1,2}$`);
const SECTION_JOINED = new RegExp(`^\\(?${LIKE_SECTION}{1,2}(\\d{1,3}[a-z]?)$`);
const SECTION_READ = /^\(?8?(§{1,2})\s?(\d{0,3}[a-z]?)/;

/**
 * Looks at one page.
 */
class PageCheck {
  /**
   * @param {{ width: number, height: number, data: Uint8Array }} picture - As it was read.
   * @param {{ own: Function, other: Function, signs: Function|null }} readers - Each reads the cut
   *   out picture of one line and returns `{ text, confidence }`. `own`: with the data the page was
   *   read with. `signs`: with data that know the sign of a paragraph; null when `own` does.
   */
  constructor(picture, readers) {
    this.picture = picture;
    this.readers = readers;
    this.left = MOST_CHECKS;
  }

  async look(kind, bbox) {
    this.left -= 1;
    const cut = this.left >= 0 && cutOut(this.picture, bbox);
    return cut ? this.readers[kind](cut) : { text: '', confidence: 0 };
  }

  /** @returns {Promise<Object|null>} The word as it is right, or null when nobody can say. */
  async number(word) {
    const { text, confidence, bbox } = word;
    const isMinus = hasMinus(this.picture, bbox, text);
    const isRead = readings => readings.filter(each => /^[-–—]/.test(each)).length > 1;
    const written = readings =>
      (isMinus || isRead(readings) ? '-' : '') + spelled(readings) + TAIL.exec(text)[0];
    if (confidence >= NO_DOUBT) return isMinus ? { ...word, text: written([text]) } : word;
    const digits = digitsOf(text);
    const second = await this.look('other', bbox);
    if (digitsOf(second.text) === digits) {
      return { ...word, text: written([text, second.text]), confidence: AGREED };
    }
    const third = await this.look('own', bbox);
    const others = digitsOf(third.text);
    if (others.length > 1 && others === digitsOf(second.text) && !/\p{L}/u.test(third.text)) {
      return { ...word, text: written([third.text, second.text]), confidence: AGREED };
    }
    if (others !== digits || confidence < LEAST_KEPT) return null;
    const sure = Math.max(KEPT, confidence);
    return { ...word, text: written([text, third.text]), confidence: sure, isUnsure: true };
  }

  /** The sign of a paragraph, when it is one. */
  async section(bbox, number) {
    const { text } = await this.look('signs', bbox);
    const [, sign, found] = SECTION_READ.exec(text.trim()) || [];
    if (!sign) return null;
    const isUnsure = Boolean(number && found && number !== found);
    return { sign, number: number || found, isUnsure };
  }

  async line(line) {
    const words = joinPieces(line.words || []);
    const out = [];
    for (let at = 0; at < words.length; at += 1) {
      const word = words[at];
      const next = words[at + 1];
      const [, joined] = SECTION_JOINED.exec(word.text) || [];
      const isShort = words.length < 3;
      const isBefore = SECTION_ALONE.test(word.text) && /^\d+[a-z]?,?$/.test(next?.text || '');
      const isSection =
        this.readers.signs && (isBefore || (joined && (isShort || LAW.test(next?.text || ''))));
      const found = isSection && (await this.section(word.bbox, isBefore ? '' : joined));
      if (found) {
        const open = word.text.startsWith('(') ? '(' : '';
        const text = isBefore ? found.sign : `${found.sign} ${found.number}`;
        const sure = { confidence: AGREED, isSure: true, isUnsure: found.isUnsure };
        out.push(...this.apart({ ...word, text: open + text, ...sure }));
        continue;
      }
      const checked = isNumber(word.text) ? await this.number(word) : word;
      if (checked) out.push(...(isNumber(checked.text) ? this.divide(checked) : [checked]));
      else out.push({ ...word, confidence: 0, isUnsure: true });
    }
    return { ...line, words: out };
  }

  /**
   * Between `§ 4` and `§ 6`, or right behind `§ 4`, a line with nothing but `85` is `§ 5`, even when no
   * second look finds the sign.
   */
  countSections(lines) {
    const numbers = lines.map(({ words }) =>
      words[0]?.isSure && words[0].text === '§' ? parseInt(words[1]?.text, 10) || null : null
    );
    const isNear = (from, step, wanted) => {
      for (let at = from + step; at >= 0 && at < lines.length; at += step) {
        if (numbers[at]) return numbers[at] === wanted;
      }
      return false;
    };
    return lines.map((line, at) => {
      if (line.words.length !== 1) return line;
      const [word] = line.words;
      const number = Number(SECTION_JOINED.exec(word.text)?.[1]);
      if (!number || !(isNear(at, -1, number - 1) || isNear(at, 1, number + 1))) return line;
      numbers[at] = number;
      const { isUnsure: _, ...rest } = word;
      const text = `§ ${number}`;
      return { ...line, words: this.apart({ ...rest, text, confidence: AGREED, isSure: true }) };
    });
  }

  /** `§ 5` is two words, or it is no text that people search for. */
  apart(word) {
    const [sign, number] = word.text.split(' ');
    if (!number) return [word];
    const { x0, x1 } = word.bbox;
    const width = (x1 - x0) / (sign.length + number.length + 0.5);
    const end = x0 + sign.length * width;
    return [
      { ...word, text: sign, bbox: { ...word.bbox, x1: end } },
      { ...word, text: number, bbox: { ...word.bbox, x0: end + width / 2 } }
    ];
  }

  /** A short line by itself, from two readings that agree. */
  async short(bbox) {
    if (this.readers.signs) {
      const signed = await this.look('signs', bbox);
      const [all, sign, number] = SECTION_READ.exec(signed.text.trim()) || [];
      if (sign && all.length === signed.text.trim().length) {
        const own = await this.look('own', bbox);
        const seen = SECTION_JOINED.exec(own.text.replace(/\s/g, ''))?.[1];
        const right = seen || number;
        if (!right) return null;
        const isUnsure = Boolean(seen && number && seen !== number);
        const text = `${sign} ${right}`;
        return this.apart({ text, confidence: AGREED, bbox, isSure: true, isUnsure });
      }
    }
    const own = await this.look('own', bbox);
    const plain = text => text.replace(/[^\p{L}\p{N}]/gu, '');
    if (plain(own.text).length < 2 || own.confidence < LEAST_KEPT) return null;
    const other = await this.look('other', bbox);
    if (plain(own.text) !== plain(other.text)) return null;
    return [{ text: own.text.trim(), confidence: AGREED, bbox, isSure: true }];
  }

  /** Short lines between others that were not seen, or that were read as nothing. */
  async missedLines(lines) {
    const sure = lines.filter(({ words }) =>
      words.some(({ confidence }) => confidence >= LEAST_KEPT)
    );
    const usual = middle(sure.map(({ bbox }) => heightOf(bbox)));
    if (sure.length < 5 || !usual) return lines;
    const { width } = this.picture;
    const column = around(sure.map(({ bbox }) => bbox));
    const spans = sure.map(({ bbox }) => bbox).sort((a, b) => a.y0 - b.y0);
    const found = [];
    let end = spans[0].y1;
    for (const { y0, y1 } of spans) {
      if (y0 - end > 0.8 * usual) {
        for (const box of inkRows(this.picture, {
          x0: column.x0,
          x1: column.x1,
          y0: end,
          y1: y0
        })) {
          const isLine =
            heightOf(box) > LEAST_HEIGHT * usual &&
            heightOf(box) < MOST_HEIGHT * usual &&
            box.x1 - box.x0 < MOST_WIDTH * width;
          const words = isLine && (await this.short(box));
          if (words) found.push({ bbox: box, words });
        }
      }
      end = Math.max(end, y1);
    }
    if (!found.length) return lines;
    // What was read there before was not sure of anything.
    const isFree = ({ bbox, words }) =>
      words.some(({ confidence }) => confidence >= LEAST_KEPT) ||
      !found.some(({ bbox: own }) => bbox.y0 < own.y1 && bbox.y1 > own.y0);
    return [...lines.filter(isFree), ...found].sort((a, b) => a.bbox.y0 - b.bbox.y0);
  }

  /**
   * Two numbers of cells that stand close together were read as one: `2` and `0,02` as `20,02`. More
   * room between two digits, where no sign and no thousands are, shows it.
   */
  divide(word) {
    const digits = digitsOf(word.text);
    if (digits.length < 3 || !/^[-\d.,]+[€%]?$/.test(word.text)) return [word];
    const rooms = roomBetweenDigits(this.picture, word.bbox, digits.length) ?? [];
    const decimals = /[.,](\d{1,2})\D*$/.exec(word.text)?.[1].length ?? 0;
    const splits = rooms.filter(({ behind }) => {
      const at = placeBefore(word.text, behind);
      return /\d/.test(word.text[at - 1]) && behind > 2 && (behind - decimals) % 3 !== 0;
    });
    if (splits.length !== 1) return [word];
    const [{ behind, x }] = splits;
    const at = placeBefore(word.text, behind);
    const { bbox } = word;
    return [
      { ...word, text: word.text.slice(0, at), bbox: { ...bbox, x1: x } },
      { ...word, text: word.text.slice(at), bbox: { ...bbox, x0: x } }
    ];
  }

  /**
   * `5,01` and `501` have the same digits, so readings agree on them although the comma was not
   * seen. The room between the digits shows it. In a column of amounts, a number that shows neither
   * is left out.
   */
  evenAmounts(lines) {
    const numbers = lines.flatMap(line =>
      line.words
        .filter(({ text, confidence }) => confidence && isNumber(text))
        .map(word => ({ line, word }))
    );
    const usual = middle(numbers.map(({ word }) => heightOf(word.bbox)));
    if (numbers.filter(({ word }) => WITH_COMMA.test(word.text)).length < LEAST_COLUMN) return;
    /** How many decimals the column of a number has. */
    const decimalsOf = new Map();
    for (const { words } of columnsOf(numbers, usual)) {
      const counts = [1, 2].map(
        places => words.filter(({ text }) => decimalsIn(text) === places).length
      );
      const most = Math.max(...counts);
      if (most < LEAST_COLUMN || most < LEAST_AMOUNTS * words.length) continue;
      for (const word of words) decimalsOf.set(word, counts.indexOf(most) + 1);
    }
    for (const { word } of numbers) {
      const places = decimalsOf.get(word);
      const [, whole, decimals] = WITH_POINT.exec(word.text) || [];
      const isPoint = places
        ? places === decimalsIn(word.text)
        : /\.\d{3}\.\d\d\D*$/.test(word.text);
      if (whole && isPoint) {
        word.text = `${whole},${decimals}`;
        continue;
      }
      if (!/^\D*\d{3,}\D*$/.test(word.text) || YEAR.test(word.text)) continue;
      const rooms = roomBetweenDigits(this.picture, word.bbox, digitsOf(word.text).length);
      const at = placeBefore(word.text, places ?? 2);
      if (rooms?.some(({ behind }) => behind === (places ?? 2))) {
        if (places) word.text = `${word.text.slice(0, at)},${word.text.slice(at)}`;
        else word.isUnsure = true;
      } else if (!rooms && places) Object.assign(word, { confidence: 0, isUnsure: true });
    }
  }

  /** Numbers that stand in a column of numbers and were not seen at all. */
  async missedNumbers(lines) {
    const numbers = lines.flatMap(line =>
      line.words
        .filter(({ text, isUnsure }) => isUnsure || isNumber(text) || /^\d$/.test(text))
        .map(word => ({ line, word }))
    );
    const usual = middle(numbers.map(({ word }) => heightOf(word.bbox)));
    if (numbers.length < 2 * LEAST_COLUMN || !usual) return;
    const real = columnsOf(numbers, usual);
    for (const line of new Set(numbers.map(({ line: own }) => own))) {
      const own = numbers.filter(entry => entry.line === line).map(({ word }) => word.bbox);
      const { y0, y1 } = around(own);
      if (y1 - y0 > 2 * usual) continue;
      for (const { left, right } of real) {
        const box = { x0: left, x1: right + 0.2 * usual, y0, y1 };
        const isTaken = lines.some(({ words }) =>
          words.some(
            ({ bbox }) => bbox.x0 < box.x1 && bbox.x1 > box.x0 && bbox.y0 < y1 && bbox.y1 > y0
          )
        );
        if (isTaken || !hasInk(this.picture, box)) continue;
        const [first, second] = [await this.look('own', box), await this.look('other', box)];
        const digits = digitsOf(first.text);
        if (!digits && !digitsOf(second.text)) continue;
        if (digits !== digitsOf(second.text) || !isNumber(`0${first.text}`)) {
          line.words.push({ text: '?', confidence: 0, bbox: box, isUnsure: true });
        } else {
          const text = spelled([first.text, second.text]) + TAIL.exec(first.text)[0];
          const ink = inkRows(this.picture, box)[0] ?? box;
          const isMinus = hasMinus(this.picture, ink, first.text);
          line.words.push({ text: (isMinus ? '-' : '') + text, confidence: AGREED, bbox: ink });
        }
        line.words.sort((a, b) => a.bbox.x0 - b.bbox.x0);
      }
    }
  }
}

const plainOf = text => text.replace(/[^\p{L}\p{N}]/gu, '');
/** What data without these letters reads them as. They tell nothing about the dots. */
const UNKNOWN_TO_OTHERS = { ä: 'a', ö: 'oé', ü: 'u', Ä: 'A', Ö: 'O', Ü: 'U', ß: 'BR' };
/** So many letters are not the same by chance, however unsure both readings are. */
const LONG_WORD = 5;
const LEAST_SURE = 10;
/** Whether two readings of a word agree, as far as the second one knows the letters. */
function agrees(own, other) {
  const [one, two] = [[...plainOf(own)], [...plainOf(other)]];
  return (
    one.length === two.length &&
    one.every((letter, at) => letter === two[at] || UNKNOWN_TO_OTHERS[letter]?.includes(two[at]))
  );
}
/** What the lines and specks around a word are read as. */
const withoutSpecks = text => text.replace(/^["'‘’“”„‚`´|*_]+(?=[\p{L}\p{N}])/u, '');

/**
 * A word nobody was sure of, cut out and read by itself. Two readings that agree letter by letter
 * are right; the data of two languages do not make the same mistake. A piece of a word is no word.
 *
 * @param {{ text: string, bbox: Object }} word
 * @param {Object} picture - The one it was read from.
 * @param {{ own: Function, other: Function }} readers - See `PageCheck`.
 * @returns {Promise<{ text: string, confidence: number }|null>} Null when nobody can say.
 */
export async function readWordAgain({ text, bbox }, picture, readers) {
  const cut = cutOut(picture, bbox);
  if (!cut || isPiece(picture, bbox)) return null;
  const isWord = each =>
    /\p{L}{3}/u.test(each.text) &&
    each.confidence >= (plainOf(each.text).length < LONG_WORD ? LEAST_KEPT : LEAST_SURE);
  const other = await readers.other(cut);
  if (!isWord(other)) return null;
  const agreed = agrees(text, other.text) ? { text } : await readers.own(cut);
  if (!agrees(agreed.text, other.text) || (agreed.text !== text && !isWord(agreed))) return null;
  const [own, second] = [agreed.text, other.text].map(each => withoutSpecks(each.trim()));
  const isShorter = second.length < own.length && plainOf(own) === plainOf(second);
  return { text: isShorter ? second : own, confidence: AGREED };
}

/**
 * @param {Object[]} lines - From `startRecognition().read`.
 * @param {Object} picture - The one they were read from.
 * @param {{ own: Function, other: Function, signs: Function|null }} readers - See `PageCheck`.
 * @returns {Promise<Object[]>} The lines. Two marks are new on words. `isSure`: a sign or a short line
 *   that two readings found. `isUnsure`: a number they do not agree on, mostly with a confidence of 0,
 *   so that it is left out: a wrong amount is worse than none.
 */
export async function checkLines(lines, picture, readers) {
  const page = new PageCheck(picture, readers);
  const checked = [];
  for (const line of lines) checked.push(await page.line(line));
  const found = await page.missedLines(checked);
  const all = readers.signs ? page.countSections(found) : found;
  await page.missedNumbers(all);
  page.evenAmounts(all);
  return all;
}
