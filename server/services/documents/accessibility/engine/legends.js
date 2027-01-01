// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds the legends of maps and drawings: names in a column, each with a sign
 * of its own look before it. Works on the letters and shapes of a page, because
 * the entries can have come out as texts, as a list or as a table.
 *
 * @module services/documents/accessibility/engine/legends
 */
import { gapsOf, heightOf, isBeside, join, middleOf, widthOf } from './boxes.js';
import { joinClasses } from './classRows.js';
import { byPlace, nearIn } from './touching.js';

/** What stands above a legend. */
const HEADING =
  /^(?:Kartenl|L)egende(?!\p{L})|^(?:Karten)?(?:Zeichenerklärung|Planzeichen(?:erklärung)?|Signaturen?)(?!\p{L})|^(?:Map )?(?:Legend|Key)\s*:?$/iu;
const LONGEST_HEADING = 40;
/** What stands under a map is no entry of its legend. */
const SOURCE = /^\W*(?:Quelle|Source|Datenquelle|Kartengrundlage|Stand|Hinweis)(?!\p{L})|©/iu;
/** Letters. */
const LONGEST_ENTRY = 110;
const SAMPLE = /^[+\-–−]\s?\d+(?:$|\s+\p{L}{3})/u;
/** The next line belongs to it. */
const GOES_ON = /(?:\p{L}-|[,&/]|(?<!\p{L})(?:und|oder|and|or|der|des|die|von|für|in|of|the))$/u;
const MANY_VALUES = /(?:\d+[.,]\d+\s?%.*){3}/u;
const HAS_WORD = /\p{L}{3}/u;
const SENTENCE = /\p{L}{3}[.!?](?:\s+\p{Lu}|$)/u;
const SHORT_FORM = /(?:^|[\s(])(?:etc|usw|bzw|inkl|zzgl|insg|sonst)\./iu;
/** Points. */
const WIDEST_SIGN = 100;
const HIGHEST_SIGN = 45;
const SMALLEST_SIGN = 3;
const SAME_EDGE = 3;
/** Points from one entry to the next, and from a heading to the first one. */
const ENTRY_GAP = 60;
/** Between the columns of one legend. */
const COLUMN_GAP = 160;
/** In heights of a letter. */
const SIGN_GAP = 4;
const COUNT_GAP = 10;
const LINE_STEP = 1.75;
const FEWEST_KEYS = 4;
/** From one entry of a small legend to the next, in heights of a letter. */
const TIGHT = 2.2;
const COUNT = /^\(\s?\d[\d.\s]*\)$/;
const YEARS = /^(?:19|20)\d\d$/;
/** Shapes of one look and size. More are the points of a chart. */
const MOST_ALIKE = 12;
const MOST_POINTS = 5;
/** Lines without signs under a heading. */
const MOST_UNDER = 12;
const KEY = /^(\p{Lu}{1,2}|\d{1,2})(?:$|\s(?=\p{L}{3})(.+))/u;
/** Other shapes among the entries of a legend, for each entry. */
const MOST_STRAY = 8;

const charOf = ({ code, says }) =>
  says ?? (code === 2 ? '-' : code >= 32 ? String.fromCodePoint(code) : ' ');

/**
 * Letters as the lines a reader sees: words on one line, close to each other.
 *
 * @param {Object[]} letters - Of `readDocument`, in the order they are read.
 * @param {number} [widest] - Between two letters of one line, in heights of a letter.
 * @param {(one: Object, next: Object) => boolean} [isParted] - Whether a line ends between two letters.
 * @returns {Array<{ text: string, box: number[], size: number, font?: string, isTurned?: boolean }>}
 */
export function linesOf(letters, widest = 0.8, isParted = () => false) {
  const lines = [];
  let last = null;
  for (const letter of letters) {
    const char = charOf(letter);
    if (!char.trim()) {
      // The space some programs write inside of `ft` and other joined letters parts no words.
      const [end, right] = [letter.box?.[2], last?.box[2]];
      const isWithin = end < right - 0.05 * last?.size && end > right - last?.size;
      if (last && !isWithin) last.isSpaced = true;
      continue;
    }
    const { fontSize, matrix } = letter.text;
    const size = fontSize * Math.hypot(matrix[2], matrix[3]) || 1;
    const length = Math.hypot(matrix[0], matrix[1]) || 1;
    const [cos, sin] = [matrix[0] / length, matrix[1] / length];
    let gap = Infinity;
    if (last) {
      const { box } = last.letter;
      const [dx, dy] = [letter.x - last.letter.x, letter.y - last.letter.y];
      const width = Math.abs(cos) * widthOf(box) + Math.abs(sin) * heightOf(box);
      const across = Math.abs(dy * cos - dx * sin);
      // Numbers at two points of a map can touch. Each is a text of its own, and a little higher.
      const isOther =
        letter.text.key !== last.letter.text.key &&
        across > 0.15 * size &&
        Math.abs(size - last.size) < 0.05 * size &&
        /^\d$/.test(char) &&
        /\d$/.test(last.text);
      const isOnLine = across < 0.4 * size && !isOther;
      const along = dx * cos + dy * sin;
      if (isOnLine && along > -0.2 * size) {
        gap = along - width;
        // Joined letters such as `fl` begin at one place, and each has its own part of the box.
        if (gap > 0 && cos > 0.99) gap = Math.min(gap, letter.box[0] - last.box[2]);
      }
    }
    if (gap < widest * size && !isParted(last.letter, letter)) {
      last.text += (last.isSpaced || gap > 0.2 * size ? ' ' : '') + char;
      last.box = join(last.box, letter.box);
      last.letter = letter;
      last.isSpaced = false;
    } else {
      last = { text: char, box: [...letter.box], size, letter, isSpaced: false };
      last.font = letter.text.font?.name;
      last.color = letter.text.color;
      if (Math.abs(sin) > 0.2) last.isTurned = true;
      lines.push(last);
    }
  }
  return lines.map(({ text, box, size, font, color, isTurned }) => ({
    text,
    box,
    size,
    ...(font ? { font } : {}),
    ...(color ? { color } : {}),
    ...(isTurned ? { isTurned } : {})
  }));
}

export const isLegendHeading = text =>
  text.length <= LONGEST_HEADING && HEADING.test(text.replace(/^L egende/, 'Legende'));

/** Whether a shape or a small picture can stand before an entry. */
const isSign = ({ box }) =>
  widthOf(box) <= WIDEST_SIGN &&
  heightOf(box) <= HIGHEST_SIGN &&
  widthOf(box) + heightOf(box) > SMALLEST_SIGN;

/** A name on a map lies over the edges of what is drawn there. An entry has free ground. */
const isOnMap = ({ box }, areasNear) =>
  areasNear(box).some(({ box: other }) => {
    const [left, right] = [Math.max(box[0] + 1, other[0]), Math.min(box[2] - 1, other[2])];
    const [low, high] = [Math.max(box[1] + 1, other[1]), Math.min(box[3] - 1, other[3])];
    if (left >= right || low >= high) return false;
    return (
      other[0] > box[0] + 1 ||
      other[1] > box[1] + 1 ||
      other[2] < box[2] - 1 ||
      other[3] < box[3] - 1
    );
  });

const lookOf = ({ color, lineColor, points, isPicture, key, isFilled }) =>
  isPicture ? key : [isFilled === false ? '' : color, lineColor, points].join('|');

const pointOf = shape =>
  [lookOf(shape), Math.round(widthOf(shape.box)), Math.round(heightOf(shape.box))].join('|');

/**
 * The shapes right before a line, with their looks: a sign can be drawn in several pieces.
 * `signsNear`: from `nearIn`.
 */
function signAt({ box, size }, signsNear) {
  const reach = Math.max(SIGN_GAP * size, 20);
  const before = [box[0] - reach - 1, box[1], box[0] + 3, box[3]];
  const own = signsNear(before, 0.3 * size).filter(({ box: sign }) => {
    const gap = box[0] - sign[2];
    const isLevel = isBeside(box, sign, 1, 0.3 * size) || isBeside(sign, box, 1, 0.3 * size);
    return isLevel && gap > -2 && gap < reach;
  });
  if (!own.length) return null;
  return {
    box: own.map(({ box: sign }) => sign).reduce(join),
    look: [...new Set(own.map(lookOf))].sort().join(' '),
    colors: own
      .filter(({ isPicture, isFilled, color }) => !isPicture && isFilled !== false && color)
      .map(({ color }) => String(color))
  };
}

/** `Bebauungs-` and `plänen` are one word. */
const joined = lines =>
  lines.reduce((text, line) =>
    /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(line) ? text.slice(0, -1) + line : `${text} ${line}`
  );

const isEntry = ({ text }) =>
  text.length <= LONGEST_ENTRY &&
  /[\p{L}\p{N}]/u.test(text) &&
  !SOURCE.test(text) &&
  !isLegendHeading(text) &&
  !MANY_VALUES.test(text) &&
  !(SENTENCE.test(text) && !SHORT_FORM.test(text) && text.split(/\s+/).length > 4);

/** One letter of a font of signs at each tree of a map. */
function withoutTrees(lines) {
  const counts = new Map();
  for (const { text } of lines) counts.set(text, (counts.get(text) || 0) + 1);
  return lines.filter(({ text }) => !/^\p{L}$/u.test(text) || counts.get(text) <= MOST_ALIKE);
}

/** `200`, `300`, `400` in one row are the scale of a map. Years are not. */
const isScale = ({ entries }) =>
  entries.length > 2 &&
  entries.every(text => /^\d+$/.test(text) && !YEARS.test(text)) &&
  entries.every(
    (text, at) => !at || Number(text) - Number(entries[at - 1]) === entries[1] - entries[0]
  ) &&
  entries[1] - entries[0] >= 10;

/** The lines that begin at one edge, from the top, cut where a sign stands or room is left. */
function entriesOf(column, signsNear) {
  const entries = [];
  let last = null;
  let seen = '';
  for (const line of column) {
    const sign = signAt(line, signsNear);
    const step = last ? last.lines.at(-1).box[1] - line.box[1] : Infinity;
    const isNext = step < LINE_STEP * line.size && Math.abs(last.size - line.size) < 1;
    // The second line beside the sign of the first one.
    const isSame = sign && last?.sign && String(sign.box) === seen;
    // The first line stands above the middle of the sign.
    const isSecond =
      sign &&
      last &&
      !last.sign &&
      last.lines.length === 1 &&
      middleOf(sign.box, 1) > middleOf(line.box, 1) + 0.2 * line.size;
    const isRest = last && GOES_ON.test(last.lines.at(-1).text);
    if (isNext && (!sign || isSame || isSecond || isRest)) {
      last.lines.push(line);
      last.sign ??= sign;
    } else {
      last = { lines: [line], size: line.size, sign };
      entries.push(last);
    }
    seen = sign ? String(sign.box) : '';
  }
  // The sign can stand beside the second line of an entry, when the entries are further apart.
  const topOf = entry => entry.lines[0].box[1];
  const signed = entries.filter(({ sign }) => sign);
  const steps = signed.slice(1).map((entry, at) => signed[at].lines.at(-1).box[1] - topOf(entry));
  entries.forEach((entry, at) => {
    const above = entries[at - 1];
    if (!entry.sign || !above || above.sign || above.lines.length > 1) return;
    const step = topOf(above) - topOf(entry);
    if (Math.abs(above.size - entry.size) > 0.5 || step > LINE_STEP * entry.size) return;
    if (steps.length && Math.min(...steps) > 1.3 * step) entry.lines.unshift(...above.lines);
  });
  return entries.map(({ lines, size, sign }) => ({
    text: joined(lines.map(({ text }) => text)),
    isOnMap: lines.some(line => line.isOnMap),
    box: [...lines.map(({ box }) => box), ...(sign ? [sign.box] : [])].reduce(join),
    size,
    sign,
    place: lines.map(({ box }) => box).reduce(join)
  }));
}

const isUnder = (a, b) =>
  Math.abs(middleOf(a.sign.box, 0) - middleOf(b.sign.box, 0)) < SAME_EDGE ||
  Math.abs(a.sign.box[0] - b.sign.box[0]) < 1;

/** A text on a ground of its own, with an arrow or a picture before that ground. */
const isCard = ({ place, sign }, shapesNear) =>
  shapesNear(place).some(
    ({ box, isFilled, isPicture }) =>
      !isPicture &&
      isFilled !== false &&
      isBeside(place, box, 0) &&
      isBeside(place, box, 1) &&
      box[0] <= place[0] &&
      box[2] >= place[2] &&
      box[0] >= sign.box[2] - 1 &&
      heightOf(box) < 6 * heightOf(place)
  );

/** Different signs right under each other. Points of a chart or a map lie anywhere. */
const isTight = entries =>
  entries.length > 1 &&
  new Set(entries.map(({ sign }) => sign.look)).size === entries.length &&
  entries.every(
    ({ sign, size }, at) =>
      !at ||
      (Math.abs(sign.box[0] - entries[0].sign.box[0]) < 0.3 &&
        Math.abs(heightOf(sign.box) - heightOf(entries[0].sign.box)) < 0.5 &&
        Math.abs(widthOf(sign.box) - widthOf(entries[0].sign.box)) < 0.5 &&
        Math.abs(middleOf(entries[at - 1].sign.box, 1) - middleOf(sign.box, 1)) < TIGHT * size)
  );

/** Runs of entries with signs under each other that do not all look the same: bullets do. */
function runsOf(entries, heading, shapesNear) {
  const runs = [[]];
  for (const entry of entries) {
    const run = runs.at(-1);
    const isFar = run.length && run.at(-1).box[1] - entry.box[3] > ENTRY_GAP;
    if (!entry.sign || isFar || (run.length && !isUnder(run.at(-1), entry))) runs.push([]);
    if (entry.sign) runs.at(-1).push(entry);
  }
  return runs.filter(run => {
    if (!run.length || !run.every(isEntry)) return false;
    // Years, each with a color of its own, are the series of a chart. Other numbers stand on it.
    const isOfYears =
      run.length > 1 &&
      run.every(({ text }) => YEARS.test(text)) &&
      new Set(run.map(({ sign }) => sign.look)).size === run.length;
    if (!isOfYears && run.every(({ text }) => /^[-−–\d.,\s]+$/.test(text))) return false;
    // The names of boxes or formulas: `b`, `c2`.
    if (2 * run.filter(({ text }) => /^\p{L}\d?$/u.test(text)).length >= run.length) return false;
    if (!isOfYears && run.length < 3 && !run.some(({ text }) => HAS_WORD.test(text))) return false;
    if (run.filter(entry => isCard(entry, shapesNear)).length > 0.5 * run.length) return false;
    const hidden = run.filter(entry => entry.isOnMap).length;
    const isMostlyHidden = hidden && (run.length < 3 || hidden > 0.5 * run.length);
    if (isMostlyHidden && !isTight(run) && !heading(run)) return false;
    const looks = new Set(run.map(({ sign }) => sign.look)).size;
    return looks > 1 || (run.length === 1 && HAS_WORD.test(run[0].text) && heading(run));
  });
}

/** Points, more than the lines of one row differ in height. */
const ROW_LEVEL = 2;

const bottomOf = ({ box }) => [box[1]];

/** Entries beside each other, each behind a sign of the same size and another look. */
function rowsOf(lines, signsNear) {
  const rows = [];
  // Rows by their height on the page: only those of the same or the next level can be meant.
  const levels = new Map();
  for (const { text, box, size, isOnMap: isHidden } of lines) {
    if (isHidden) continue;
    const sign = signAt({ box, size }, signsNear);
    if (!sign || !isEntry({ text })) continue;
    const entry = { text, sign, size, line: box, box: join(box, sign.box) };
    const level = Math.floor(box[1] / ROW_LEVEL);
    const near = [-1, 0, 1].flatMap(step => levels.get(level + step) || []);
    const row = near
      .sort((a, b) => a - b)
      .map(at => rows[at])
      .find(
        ([first]) =>
          Math.abs(first.line[1] - box[1]) < 1.5 &&
          Math.abs(first.size - size) < 0.5 &&
          [widthOf, heightOf].every(side => Math.abs(side(first.sign.box) - side(sign.box)) < 1)
      );
    if (row) row.push(entry);
    else {
      levels.set(level, [...(levels.get(level) || []), rows.length]);
      rows.push([entry]);
    }
  }
  return rows.filter(row => new Set(row.map(({ sign }) => sign.look)).size > 1);
}

const nameBeside = (key, linesAt) =>
  linesAt(key.box[1] - 0.31 * key.size, key.box[1] + 0.31 * key.size).find(
    line =>
      HAS_WORD.test(line.text) &&
      Math.abs(line.box[1] - key.box[1]) < 0.3 * key.size &&
      line.box[0] > key.box[2] &&
      line.box[0] - key.box[2] < SIGN_GAP * key.size
  );

/** Entries with a letter or a number for a sign: `A  Warnemünde`. */
function keysOf(lines) {
  const linesAt = byPlace(lines, bottomOf);
  const keys = lines.flatMap(line => {
    const [, key, name] = line.text.match(KEY) || [];
    if (!key) return [];
    if (name) return [{ ...line, key, name, edge: null }];
    const found = nameBeside(line, linesAt);
    if (!found) return [];
    const box = join(line.box, found.box);
    return [{ ...line, key, name: found.text, edge: found.box[0], own: line.box, box }];
  });
  const columns = [];
  for (const entry of keys.sort((a, b) => b.box[3] - a.box[3])) {
    const isUnderOne = ([first]) =>
      Math.abs(first.box[0] - entry.box[0]) < SAME_EDGE ||
      (first.own &&
        entry.own &&
        Math.abs(middleOf(first.own, 0) - middleOf(entry.own, 0)) < SAME_EDGE);
    const column = columns.find(own => isUnderOne(own) && Math.abs(own[0].size - entry.size) < 0.5);
    if (column) column.push(entry);
    else columns.push([entry]);
  }
  return columns
    .filter(
      column =>
        column.length >= FEWEST_KEYS &&
        new Set(column.map(({ key }) => key)).size === column.length &&
        column.every(
          ({ edge }, _, [first]) =>
            edge === null || first.edge === null || Math.abs(edge - first.edge) < SAME_EDGE
        )
    )
    .map(column => ({
      box: column.map(({ box }) => box).reduce(join),
      entries: column.map(({ key, name }) => `${key} ${name}`),
      isKeys: true
    }));
}

/** Names right under the word "Legende" at its own edge: their signs can be drawn in any way. */
function linesUnder(heading, lines) {
  const own = [];
  let last = heading;
  const under = lines
    .filter(({ box }) => Math.abs(box[0] - heading.box[0]) < 1)
    .sort((a, b) => b.box[3] - a.box[3]);
  for (const line of under) {
    if (line === heading || line.box[3] > last.box[3] - 1) continue;
    const isNext = last.box[1] - line.box[3] < line.size;
    if (!isNext || !isEntry(line) || !HAS_WORD.test(line.text)) break;
    own.push(line);
    last = line;
  }
  return own.length <= MOST_UNDER ? own : [];
}

/** Four or more signs under each other at one edge: the points of a chart never are. */
const isColumn = signs =>
  signs.length > 3 &&
  [0, 2].some(side => signs.every(sign => Math.abs(sign[side] - signs[0][side]) < 0.5));

/**
 * The color that names each sign, or null. A shadow or a frame that all signs have in common says
 * nothing, and a sign of several colors has none that names it.
 */
function colorsOf(entries) {
  const all = entries.map(({ sign }) => sign.colors || []);
  const shared =
    all.length > 1 ? all[0].filter(color => all.every(own => own.includes(color))) : [];
  return all.map(own => {
    const named = own.length > 1 ? own.filter(color => !shared.includes(color)) : own;
    return named.length === 1 ? named[0] : null;
  });
}

const groupOf = entries => ({
  box: entries.map(({ box }) => box).reduce(join),
  entries: entries.map(({ text }) => text),
  signs: entries.map(({ sign }) => sign.box),
  colors: [...new Set(entries.flatMap(({ sign }) => sign.colors || []))],
  colorsOfEntries: colorsOf(entries),
  tops: entries.map(({ box }) => box[3]),
  isTight: isTight(entries)
});

/** Between names on a map lie streets and houses, in a legend nothing but its signs. */
const isCrowded = ({ box, entries, signs, heading }, shapesNear) =>
  !heading &&
  shapesNear(box).filter(
    ({ box: own }) =>
      isBeside(own, box, 0) &&
      isBeside(own, box, 1) &&
      !signs.some(sign => gapsOf(own, sign).join() === '0,0')
  ).length >
    MOST_STRAY * entries.length;

/**
 * `Abnahme` over `unter 2 %` and `Zunahme` over another `unter 2 %`: the entries of such a legend
 * get the words above them, or nobody can tell which is which.
 */
function nameTwins(group, lines) {
  const { entries, tops, box } = group;
  if (!tops || new Set(entries).size === entries.length) return;
  const heads = lines
    .filter(
      ({ text, box: own, size }) =>
        !entries.some(entry => entry.includes(text)) &&
        HAS_WORD.test(text) &&
        text.length <= LONGEST_HEADING &&
        own[1] > Math.min(...tops) &&
        own[1] < box[3] + 0.5 * size &&
        Math.abs(own[0] - box[0]) < size
    )
    .sort((a, b) => a.box[1] - b.box[1]);
  const headOf = top => heads.find(({ box: own }) => own[1] > top - 2);
  const owners = tops.map(headOf);
  if (new Set(owners).size < 2 || owners.includes(undefined)) return;
  group.entries = entries.map((entry, at) => `${owners[at].text}: ${entry}`);
  group.box = owners.map(({ box: own }) => own).reduce(join, box);
}

/** `(16)` behind an entry: how many areas have that color. */
function addCounts(group, lines) {
  const counts = lines.filter(
    ({ text, box, size }) =>
      COUNT.test(text) &&
      isBeside(box, group.box, 1) &&
      box[0] > group.box[0] &&
      box[0] - group.box[2] < COUNT_GAP * size
  );
  if (counts.length > 1 && counts.length > 0.7 * group.entries.length)
    group.box = counts.map(({ box }) => box).reduce(join, group.box);
}

/**
 * @param {Array<{ text: string, box: number[], size: number }>} all - Lines, of `linesOf`.
 * @param {Object[]} shapes - Of a page, pictures too.
 * @param {{ hasKeys?: boolean, widest?: number }} [options] - `hasKeys`: also names with a letter for a
 *   sign; `widest`: points of a sign.
 * @returns {Array<{ box: number[], entries: string[], heading?: string, isKeys?: boolean,
 *   colors?: string[], colorsOfEntries?: Array<string|null>, signs?: number[][] }>} `colors`: of the filled signs.
 *   `signs`: the places of the signs, in the order of the entries.
 *   From the left, each from the top. A heading is only there when the file has one.
 */
export function legendsIn(all, shapes, { hasKeys = false, widest = WIDEST_SIGN } = {}) {
  const areasNear = nearIn(
    shapes.filter(({ points = 0, hasCurves, isPicture }) => !isPicture && (points > 8 || hasCurves))
  );
  const shapesNear = nearIn(shapes);
  const lines = joinClasses(withoutTrees(all))
    .filter(({ isTurned }) => !isTurned)
    .map(line => ({ ...line, isOnMap: isOnMap(line, areasNear) }));
  // The ground of a cell or a button is none.
  const wordsNear = nearIn(lines.filter(({ text }) => HAS_WORD.test(text)));
  const hasWord = ({ box: sign }) =>
    wordsNear(sign).some(({ box }) => isBeside(box, sign, 0) && isBeside(box, sign, 1));
  const signs = shapes.filter(
    shape => isSign(shape) && widthOf(shape.box) <= widest && !hasWord(shape)
  );
  const signsNear = nearIn(signs);
  const headings = lines.filter(({ text }) => isLegendHeading(text));
  const headingOf = ({ box }) =>
    headings.find(
      ({ box: own }) =>
        own[1] >= box[3] - 2 && own[1] - box[3] < ENTRY_GAP && gapsOf(own, box)[0] < ENTRY_GAP
    );
  // The points of a chart with their names: many look like each of them.
  const counts = new Map();
  for (const shape of shapes) counts.set(pointOf(shape), (counts.get(pointOf(shape)) || 0) + 1);
  const isPoint = sign =>
    signsNear(sign).some(
      shape => gapsOf(shape.box, sign).join() === '0,0' && counts.get(pointOf(shape)) > MOST_ALIKE
    );
  const isPoints = group =>
    !headingOf(group) &&
    group.entries.length <= MOST_POINTS &&
    !group.isTight &&
    !isColumn(group.signs || []) &&
    group.signs?.every(isPoint);
  const columns = [];
  for (const line of lines) {
    if (headings.includes(line)) continue;
    const column = columns.find(([first]) => Math.abs(first.box[0] - line.box[0]) < SAME_EDGE);
    if (column) column.push(line);
    else columns.push([line]);
  }
  const found = [];
  const single = [];
  for (const column of columns) {
    const entries = entriesOf(
      column.sort((a, b) => b.box[3] - a.box[3]),
      signsNear
    );
    for (const run of runsOf(entries, runs => headingOf(runs[0]), shapesNear)) {
      const group = groupOf(run);
      const isStray =
        isPoints(group) || isCrowded({ ...group, heading: headingOf(group) }, shapesNear);
      if (!isStray) found.push(group);
    }
    single.push(
      ...entries
        .filter(
          entry => entry.sign && !entry.isOnMap && isEntry(entry) && HAS_WORD.test(entry.text)
        )
        .map(own => groupOf([own]))
    );
  }
  const isIn = ({ box }) => found.some(({ box: own }) => gapsOf(own, box).join() === '0,0');
  if (hasKeys) found.push(...keysOf(lines).filter(group => !isIn(group)));
  for (const row of rowsOf(lines, signsNear)) {
    const group = groupOf(row.sort((a, b) => a.box[0] - b.box[0]));
    if (!isIn(group) && !isPoints(group) && !isScale(group)) found.push(group);
  }
  // A last column with one entry only.
  const columnsOfMany = [...found];
  for (const group of single) {
    const isBesideOne = columnsOfMany.some(
      ({ box }) => gapsOf(box, group.box)[1] === 0 && gapsOf(box, group.box)[0] < COLUMN_GAP
    );
    if (isBesideOne && !isIn(group) && !isPoints(group) && !isCrowded(group, shapesNear))
      found.push(group);
  }
  // `+6600  more cars`: the number is the sign.
  const linesAt = byPlace(lines, bottomOf);
  for (const key of lines) {
    const group = found.find(
      ({ box }) => Math.abs(box[0] - key.box[0]) < 5 && gapsOf(box, key.box)[1] < 3 * key.size
    );
    if (!group || !SAMPLE.test(key.text) || isIn(key)) continue;
    const name = HAS_WORD.test(key.text) ? null : nameBeside(key, linesAt);
    const entry = name ? { text: `${key.text} ${name.text}`, box: join(key.box, name.box) } : key;
    if (!HAS_WORD.test(entry.text) || !isEntry(entry)) continue;
    group.box = join(group.box, entry.box);
    group.entries.push(entry.text);
  }
  for (const heading of headings) {
    if (found.some(group => headingOf(group) === heading)) continue;
    const own = linesUnder(heading, lines);
    if (own.length > 1) found.push(groupOf(own.map(line => ({ ...line, sign: line }))));
  }
  for (const group of found) {
    const heading = headingOf(group);
    if (!heading) continue;
    group.heading = heading.text;
    group.box = join(group.box, heading.box);
  }
  for (const group of found) {
    nameTwins(group, lines);
    addCounts(group, lines);
  }
  return found
    .sort((a, b) => a.box[0] - b.box[0] || b.box[3] - a.box[3])
    .map(({ box, entries, heading, isKeys, colors, colorsOfEntries = [], signs }) => ({
      box,
      entries,
      ...(colors?.length ? { colors } : {}),
      // An entry that came later, such as `+6600  more cars`, has no sign.
      ...(colorsOfEntries.some(Boolean) ? { colorsOfEntries, signs } : {}),
      ...(heading ? { heading } : {}),
      ...(isKeys ? { isKeys } : {})
    }));
}
