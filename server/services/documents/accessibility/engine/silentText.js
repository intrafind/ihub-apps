// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds text that a reader sees on a page and that nobody hears, whatever step left it out. Known
 * kinds may be silent: page numbers, lines that come back on other pages, letters drawn twice, and
 * what lies outside of the page, in white on white or where it cannot be seen.
 *
 * @module services/documents/accessibility/engine/silentText
 */

/** Headers and footers stand in this outer share of a page. */
const EDGE = 0.12;
/** The same words at one place of several pages are one as well a little further in. */
const INNER = 0.2;
const PAGE_NUMBER = /^[^\p{L}\d]*\d{1,4}[^\p{L}\d]*(?:\d{1,4}[^\p{L}\d]*)?$/u;
const CALLED =
  /(?:^|[^\p{L}])(?:seite|page|blatt|s\.)\s*\d{1,4}(?!\d)|^\d{1,4} (?:von|of) \d{1,4}$/iu;

const plainKey = key => key.split('#')[0];
const signsIn = text => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
const lettersOf = text => text.replace(/[^\p{L}]/gu, '');
/** A line without its numbers, which can be those of the page. */
const nameOf = text => {
  const letters = lettersOf(text);
  return letters.length > 2 ? letters : text.replace(/\s/g, '').replace(/\d+/g, '#');
};

const isWord = name => /\p{L}{3}/u.test(name);

/** The letters of each page that a plan says: page → key → `[from, to, isCell]` of its parts. */
function spokenIn(nodes, pages) {
  const said = pages.map(() => new Map());
  const visit = ({ role, content = [], children = [] }, isAbove = false) => {
    const isCell = isAbove || role === 'TD';
    for (const { page, keys = [], from = 0, to = Infinity } of content) {
      for (const key of keys) {
        const own = said[page];
        if (!own) continue;
        if (own.has(key)) own.get(key).push([from, to, isCell]);
        else own.set(key, [[from, to, isCell]]);
      }
    }
    for (const child of children) visit(child, isCell);
  };
  for (const node of nodes) visit(node);
  return said;
}

const placeOf = ({ box: [l, b], code }, dx = 0, dy = 0) =>
  `${Math.round(l / 1.5) + dx}/${Math.round(b / 1.5) + dy}/${code}`;

/** Letters that follow each other on one line, also one that runs up the page. */
function linesOf(characters) {
  const lines = [];
  let before = null;
  for (const character of characters) {
    const [l, b, r, t] = character.box;
    const line = lines.at(-1);
    const size = Math.max(3, t - b, before ? before[3] - before[1] : 0);
    const isLevel = before && (Math.abs(before[1] - b) < 0.6 * size || Math.abs(before[0] - l) < 3);
    const gap = before ? Math.max(l - before[2], before[0] - r, b - before[3], before[1] - t) : 0;
    const sign = String.fromCodePoint(character.code || 32);
    if (isLevel && gap < 3 * size) {
      line.text += gap > 0.2 * size ? ` ${sign}` : sign;
      line.box = [
        Math.min(line.box[0], l),
        Math.min(line.box[1], b),
        Math.max(line.box[2], r),
        Math.max(line.box[3], t)
      ];
    } else lines.push({ text: sign, box: [...character.box] });
    before = character.box;
  }
  return lines;
}

/**
 * @param {Object} plan - As it is written. `unseen` has the texts nobody sees, from `planStructure`.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {{ page: number, text: string, box: number[] }[]}
 */
export function silentLines(plan, pages) {
  const said = spokenIn(plan.children, pages);
  const unseen = new Set((plan.unseen || []).map(({ page, key }) => `${page}:${key}`));
  const texts = pages.map(({ index, characters, pageBox: [left, low, right, high] }, at) => {
    const counts = new Map();
    const spoken = [];
    const silent = [];
    const cells = [];
    for (const character of characters) {
      const { key, isInvisible, isHidden } = character.text;
      const no = counts.get(key) || 0;
      counts.set(key, no + 1);
      if (character.code <= 32 || character.code === 160) continue;
      const part = said[at].get(key)?.find(([from, to]) => no >= from && no < to);
      if (part) {
        spoken.push(character);
        if (part[2]) cells.push(character.box);
        continue;
      }
      const [l, b, r, t] = character.box;
      const [x, y] = [(l + r) / 2, (b + t) / 2];
      const isOut = x < left || x > right || y < low || y > high;
      if (isInvisible || isHidden || isOut || unseen.has(`${index}:${plainKey(key)}`)) continue;
      silent.push(character);
    }
    const places = new Set(silent.length ? spoken.map(own => placeOf(own)) : []);
    const isTwin = character =>
      [-1, 0, 1].some(dx => [-1, 0, 1].some(dy => places.has(placeOf(character, dx, dy))));
    return { spoken, cells, silent: linesOf(silent.filter(own => !isTwin(own))) };
  });
  if (!texts.some(({ silent }) => silent.length)) return [];
  const isAtEdge = ([l, b, r, t], { pageBox: [left, low, right, high] }, share = EDGE) => {
    const [wide, tall] = [share * (right - left), share * (high - low)];
    return b > high - tall || t < low + tall || r < left + wide || l > right - wide;
  };
  // Which pages have a line, by its letters: the numbers in it can be those of the page.
  const pagesWith = new Map();
  const pagesAt = new Map();
  const stand = ({ box: [l, b] }, what) => `${Math.round(l / 6)}/${Math.round(b / 6)}/${what}`;
  let heard = '';
  const heardAt = new Set();
  texts.forEach(({ spoken, silent }, page) => {
    const read = linesOf(spoken);
    for (const { text, box } of read) heardAt.add(`${Math.round(box[0] / 6)}/${text}`);
    heard += `${read.map(({ text }) => lettersOf(text)).join('')}\n`;
    for (const { text } of [...read, ...silent]) {
      const name = nameOf(text);
      if (!pagesWith.has(name)) pagesWith.set(name, new Set());
      pagesWith.get(name).add(page);
    }
    for (const line of silent) {
      for (const place of new Set([stand(line, line.text), stand(line, nameOf(line.text))])) {
        if (!pagesAt.has(place)) pagesAt.set(place, new Set());
        pagesAt.get(place).add(page);
      }
    }
  });
  // Beside a value that is read, a word is part of the row, also when other pages have it.
  const isInRow = ([, b, , t], cells) =>
    cells.some(
      ([, low, , high]) =>
        t - b < 2 * (high - low) && Math.abs(low + high - b - t) < 0.5 * Math.min(t - b, high - low)
    );
  return texts.flatMap(({ silent, cells }, page) =>
    silent.flatMap(({ text, box }) => {
      if (!signsIn(text)) return [];
      if (isInRow(box, cells) && !CALLED.test(text)) return [{ page, text, box }];
      const name = nameOf(text);
      const isOuter = isAtEdge(box, pages[page]);
      const isNumber = PAGE_NUMBER.test(text) || CALLED.test(text);
      // Numbers alone look alike in many rows: they have to stand at the same place as well.
      const isAgain = isWord(name)
        ? pagesWith.get(name).size > 1
        : pagesAt.get(stand({ box }, name)).size > 1;
      const isSaid = isWord(name) && heard.includes(name);
      if (isOuter ? isNumber || isAgain : isAgain && isSaid) return [];
      // A unit in the head of a table that comes back on its next page.
      const isHeadAgain =
        /\p{L}/u.test(text) &&
        [-1, 0, 1].some(dx => heardAt.has(`${Math.round(box[0] / 6) + dx}/${text}`));
      if (isHeadAgain) return [];
      const isSame = signsIn(text) > 3 && pagesAt.get(stand({ box }, text)).size > 1;
      if (isSame && isAtEdge(box, pages[page], INNER)) return [];
      return [{ page, text, box }];
    })
  );
}
