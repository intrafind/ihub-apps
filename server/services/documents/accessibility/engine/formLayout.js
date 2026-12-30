// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the words and fields of a form stand on the page: its lines, and
 * columns that say the same side by side, one for each person.
 *
 * @module services/documents/accessibility/engine/formLayout
 */

const around = boxes => [
  Math.min(...boxes.map(([left]) => left)),
  Math.min(...boxes.map(([, bottom]) => bottom)),
  Math.max(...boxes.map(([, , right]) => right)),
  Math.max(...boxes.map(([, , , top]) => top))
];

/**
 * The lines of a page from top to bottom, each with its texts from left to
 * right; a wide gap ends a text.
 *
 * @param {Array<{ char: string, letter: Object }>} letters
 * @param {number} size - Of the letters.
 * @returns {Array<{ y: number, texts: Array<{ words: string, box: number[], letters: Object[] }> }>}
 */
export function linesOf(letters, size) {
  const lines = [];
  for (const entry of [...letters].sort((a, b) => b.letter.y - a.letter.y)) {
    const line = lines.at(-1);
    if (line && line.y - entry.letter.y < 0.6 * size) line.letters.push(entry);
    else lines.push({ y: entry.letter.y, letters: [entry] });
  }
  return lines.map(({ y, letters: own }) => {
    const texts = [];
    let end = -Infinity;
    for (const entry of own.sort((a, b) => a.letter.box[0] - b.letter.box[0])) {
      const { box } = entry.letter;
      if (box[0] - end > 0.9 * size) texts.push([]);
      texts.at(-1).push(entry);
      end = Math.max(end, box[2]);
    }
    return {
      y,
      texts: texts.map(entries => ({
        words: entries.map(({ char }) => char).join(''),
        letters: entries,
        box: around(entries.map(({ letter }) => letter.box))
      }))
    };
  });
}

const withoutNumbers = words => words.replace(/[\d()]/g, '');
/** The same words; one may go on, or have a slip of the pen near its end. */
const isSame = (a, b) => {
  const [one, other] = [a, b].map(({ words }) => withoutNumbers(words));
  if (one === other || (one.length > 5 && other.startsWith(one))) return true;
  const start = Math.ceil(0.6 * one.length);
  return (
    start > 4 &&
    Math.abs(one.length - other.length) < 3 &&
    one.slice(0, start) === other.slice(0, start)
  );
};

/** How often a line says the same, and what stands between: `Name Town Name Town` is 2. */
function repeatsIn({ texts }) {
  for (let count = texts.length; count > 1; count -= 1) {
    if (texts.length % count) continue;
    const step = texts.length / count;
    if (!texts.every((text, at) => at < step || isSame(texts[at % step], text))) continue;
    const first = texts.slice(0, step);
    const numbers = texts
      .filter((_, at) => at % step === 0)
      .map(({ words }) => parseInt(words, 10));
    const isCounted = step === 1 && numbers.every(number => number < 100);
    if (!isCounted && !/\p{L}{2}/u.test(first.map(({ words }) => words).join(''))) continue;
    return {
      count,
      texts,
      words: first.map(({ words }) => withoutNumbers(words)).join(' '),
      numbers,
      gaps: Array.from({ length: count - 1 }, (_, at) => [
        texts[(at + 1) * step - 1].box[2],
        texts[(at + 1) * step].box[0]
      ])
    };
  }
  return null;
}

/** Lines that repeat as often and leave the same gaps free. */
function groupsOf(lines) {
  const groups = [];
  for (const line of lines) {
    const own = repeatsIn(line);
    if (!own) continue;
    const both = ({ gaps }) =>
      gaps.map(([from, to], at) => [
        Math.max(from, own.gaps[at][0]),
        Math.min(to, own.gaps[at][1])
      ]);
    const group = groups.find(
      other => other.count === own.count && both(other).every(([from, to]) => from < to)
    );
    if (group) {
      group.gaps = both(group);
      group.lines.set(line, own);
    } else groups.push({ count: own.count, gaps: own.gaps, lines: new Map([[line, own]]) });
  }
  return groups.filter(({ lines: own }) => {
    const all = [...own.values()];
    // `EUR` in two columns of a table is no person, but `1.` to `3.` beside `4.` to `6.` are.
    const counted = all.filter(({ numbers }) => numbers.every(Number.isInteger));
    const isCounted =
      counted.length > 2 &&
      counted.every(
        ({ numbers }, at) =>
          !at || numbers.every((number, column) => number === counted[at - 1].numbers[column] + 1)
      );
    const words = new Set(all.map(line => line.words).filter(own => /\p{L}/u.test(own)));
    return words.size > 2 || (isCounted && words.size > 0);
  });
}

/**
 * Columns that ask the same, side by side.
 *
 * @param {Object[]} lines - From `linesOf`.
 * @param {Array<{ box: number[] }>} fields
 * @param {number} size
 * @returns {Array<{ top: number, bottom: number, ends: number[], heads: Object[]|null }>} Where they
 *   are on the page, and the texts above the columns that say whose they are.
 */
export function findColumns(lines, fields, size) {
  const found = [];
  for (const { count, gaps, lines: own } of groupsOf(lines)) {
    // A column starts where its words do.
    const ends = [...gaps.map(([, to]) => to - 1), Infinity];
    const columnOf = x => ends.findIndex(end => x < end);
    const isFull = ({ texts }) =>
      texts.every(({ box }) => columnOf(box[0]) === columnOf(box[2] - 1)) &&
      new Set(texts.map(({ box }) => columnOf(box[0]))).size === count;
    const isInOne = ({ texts }) =>
      texts.every(({ box }) => columnOf(box[0]) === columnOf(box[2] - 1));
    for (let at = 0; at < lines.length; at += 1) {
      if (!own.has(lines[at])) continue;
      let to = at;
      for (let next = at + 1; next < lines.length && isFull(lines[next]); next += 1) {
        if (own.has(lines[next])) to = next;
      }
      let from = at;
      for (let next = at - 1; next >= 0 && at - next < 4 && isInOne(lines[next]); next -= 1) {
        if (lines[next + 1].y - lines[next].y < -3 * size) break;
        if (isFull(lines[next])) from = next;
      }
      const heads = at - from === 1 && lines[from].texts.length === count && lines[from].texts;
      const top = Math.max(...lines[from].texts.map(({ box }) => box[3]));
      const below = lines[to + 1]?.texts.map(({ box }) => box[3]) || [-Infinity];
      const area = { top, bottom: Math.max(...below), ends, heads: heads || null };
      const inside = fields.filter(field => isInside(field.box, area));
      const isApart = inside.every(
        ({ box }) => box[2] - box[0] < 30 || columnOf(box[0] + 9) === columnOf(box[2] - 9)
      );
      if (
        isApart &&
        new Set(inside.map(({ box }) => columnOf((box[0] + box[2]) / 2))).size === count
      )
        found.push(area);
      at = to;
    }
  }
  return found;
}

/** Whether something stands in the area of the columns. */
export function isInside([, bottom, , top], area) {
  const middle = (bottom + top) / 2;
  return middle < area.top && middle > area.bottom;
}
