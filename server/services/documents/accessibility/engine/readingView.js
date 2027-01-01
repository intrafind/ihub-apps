// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a screen reader tells of a repaired file, in its order, and where each
 * piece stands on its page. For people who check the result with their eyes.
 *
 * @module services/documents/accessibility/engine/readingView
 */

import { readableText } from './fonts/symbolFonts.js';
import { spacedRuns } from './letterGaps.js';

const HYPHEN = /[-\u00AD\u0002\u2010]$/;
/** `Arten- und Biotopschutz`: the hyphen at the end of the line belongs to the word. */
const GOES_WITH = /^(?:und|oder|bzw|sowie|bis|and|or|to)(?!\p{L})/u;
/** In an address the hyphen belongs to it, too. */
const ADDRESS = /(?:\/\/|www\.|@)\S*$/;
const round = value => Math.round(value * 10) / 10;

const join = (box, other) =>
  box
    ? [
        Math.min(box[0], other[0]),
        Math.min(box[1], other[1]),
        Math.max(box[2], other[2]),
        Math.max(box[3], other[3])
      ]
    : [...other];

/** Letters and shapes of the pages by the key of the object they belong to. */
function indexOf(pages) {
  return pages.map(({ characters, shapes }) => {
    const index = new Map();
    const at = key => {
      if (!index.has(key)) index.set(key, { letters: [], box: null });
      return index.get(key);
    };
    for (const letter of characters) at(letter.text.key).letters.push(letter);
    for (const { key, box, clip } of shapes) if (key) at(key).box = clip || box;
    return index;
  });
}

/** Characters of a private code as `signOf` says them. */
const withoutPrivate = (says, { font }) =>
  says.replace(/[\ue000-\uf8ff]/g, char => readableText(char, font.name) || char);

/** A sign of a picture font has a private code; the repaired file says the real character. */
function signOf({ code, text, words, says }) {
  if (words !== undefined) return words;
  if (says !== undefined) return withoutPrivate(says, text);
  if (code === 2) return '-';
  const char = String.fromCodePoint(code || 0xfffd);
  return code >= 0xe000 && code <= 0xf8ff ? readableText(char, text.font.name) || char : char;
}

/** Letters as text: a space at each new line and gap, words put together again. */
export function spell(letters) {
  let text = '';
  let before = null;
  let isPair = false;
  const apart = spacedRuns(letters);
  for (const [at, letter] of letters.entries()) {
    const char = signOf(letter);
    const { fontSize, matrix } = letter.text;
    const size = fontSize * Math.hypot(matrix[2], matrix[3]) || 1;
    if (before) {
      // Along the text and across it, whichever way it runs.
      const [dx, dy] = [letter.x - before.x, letter.y - before.y];
      const length = Math.hypot(matrix[0], matrix[1]) || 1;
      const [cos, sin] = [matrix[0] / length, matrix[1] / length];
      const along = dx * cos + dy * sin;
      // As `structure/glyphs.js` finds words. Of `fl` in one sign only half of the width is known.
      const spaced = apart.find(({ from, to }) => at > from && at < to);
      const room = letter.isAfterGap ? 0.06 : isPair ? Infinity : 0.2;
      // A raised number is small, and stands far above the line for its size.
      const isRaised = letter.words !== undefined && Math.abs(along) < 6 * size;
      const isNewLine = !isRaised && (Math.abs(dy * cos - dx * sin) > 0.5 * size || along < -size);
      const [width, height] = [before.box[2] - before.box[0], before.box[3] - before.box[1]];
      const gap = along - (Math.abs(cos) * width + Math.abs(sin) * height);
      if (isNewLine && HYPHEN.test(text) && /\p{Ll}/u.test(char)) {
        const next = letters
          .slice(at, at + 6)
          .map(signOf)
          .join('');
        if (!ADDRESS.test(text)) text = GOES_WITH.test(next) ? `${text} ` : text.slice(0, -1);
      } else if (isNewLine || gap > (spaced ? spaced.room : room * size)) text += ' ';
    }
    text += char;
    isPair = before?.x === letter.x && before.y === letter.y;
    before = letter;
  }
  return text;
}

/**
 * The places of letters that follow each other: more than one when a text goes
 * on at the top of the next column.
 */
function areasOf(letters) {
  const areas = [];
  let before = null;
  for (const { box } of letters) {
    const height = Math.max(box[3] - box[1], 4);
    const isBack = before && box[1] - before[1] > 3 * height;
    if (!before || isBack) areas.push([...box]);
    else areas.push(join(areas.pop(), box));
    before = box;
  }
  return areas.map(area => area.map(round));
}

const tidy = text =>
  text
    .replace(/\u200b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** A cross in a box or a bar over a name, as a letter where it stands. */
const signAt = (box, words) => ({
  words,
  box,
  x: box[0],
  y: box[1],
  isDrawn: true,
  text: { fontSize: box[3] - box[1], matrix: [1, 0, 0, 1, box[0], box[1]] }
});

/**
 * What finds the text and the place of a node with everything in it.
 *
 * @param {Object[]} pages - From `readDocument`.
 * @returns {(node: Object, only?: number) => { page?: number, box?: number[], text: string, areas: number[][] }}
 *   `only`: just what stands on this page. `areas`: the box again, or one for each column a text runs
 *   through.
 */
export function gathererOf(pages) {
  const index = indexOf(pages);
  return (node, only) => {
    const letters = [];
    const boxes = new Map();
    const words = [];
    const visit = part => {
      const start = letters.length;
      let drawn = null;
      for (const { page, keys = [], annotation, from = 0, to = Infinity } of part.content || []) {
        if (only !== undefined && page !== only) continue;
        if (annotation !== undefined) {
          const place = pages[page]?.annotations.find(entry => entry.index === annotation);
          // The window of a comment opens anywhere.
          if (place && place.owner === undefined) boxes.set(page, join(boxes.get(page), place.box));
        }
        for (const key of keys) {
          const found = index[page]?.get(key);
          if (!found) continue;
          const own = found.letters.slice(from, to);
          letters.push(...own);
          for (const { box } of own) boxes.set(page, join(boxes.get(page), box));
          if (found.box) boxes.set(page, join(boxes.get(page), found.box));
          if (found.box && part.isSign) drawn = join(drawn, found.box);
        }
      }
      part.children?.forEach(visit);
      if (!part.actualText) return;
      // Its words stand for its letters.
      const [first] = letters.splice(start);
      if (first) letters.push({ ...first, words: part.actualText });
      else if (drawn) letters.push(signAt(drawn, part.actualText));
      else words.push(part.actualText);
    };
    visit(node);
    const [page, box] = [...boxes][0] || [];
    // The text of the plan is older than the repair of the fonts, and knows no drawn signs.
    const isChanged = letters.some(({ says, isDrawn }) => says !== undefined || isDrawn);
    return {
      page,
      box: box?.map(round),
      areas: areasOf(letters),
      text: tidy(
        (only === undefined && !isChanged && node.text) || [spell(letters), ...words].join(' ')
      )
    };
  };
}

/**
 * Gives the pictures and texts of the structure an author made their places. It only knows which
 * parts of a page they are, and a picture without a place cannot be shown to anybody.
 */
export function findPlaces(plan, pages) {
  const gather = gathererOf(pages);
  const visit = node => {
    const isPicture = node.role === 'Figure';
    if (!node.box && (isPicture || (node.content?.length && !node.children?.length))) {
      const { box, text } = gather(node);
      if (box) node.box = box;
      if (text) node.text ||= text;
    }
    if (!isPicture) node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
}

/**
 * @param {Object} plan
 * @param {Object[]} pages - From `readDocument`.
 * @returns {Object[]} `{ id, role, page, box, text, alt?, lang?, depth, rows? }`; a table is one entry
 *   with `rows: [[{ role, text, scope }]]`.
 */
export function readingView(plan, pages) {
  const gather = gathererOf(pages);
  const entries = [];
  const add = (node, role, depth, more = {}) => {
    const { areas: _, ...found } = gather(node);
    if (found.page === undefined) return;
    entries.push({
      id: node.id,
      role,
      depth,
      ...found,
      ...(node.alt ? { alt: node.alt } : {}),
      ...(node.lang ? { lang: node.lang } : {}),
      ...more
    });
  };
  const visit = (node, depth) => {
    const { role, children = [] } = node;
    if (role === 'Table') {
      const rows = [];
      const collect = part => {
        if (part.role === 'TR') {
          rows.push(
            (part.children || []).map(cell => ({
              role: cell.role,
              text: gather(cell).text,
              ...(cell.scope ? { scope: cell.scope } : {}),
              ...(cell.colSpan > 1 ? { colSpan: cell.colSpan } : {}),
              ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {})
            }))
          );
        } else if (part.role !== 'Caption') part.children?.forEach(collect);
        else visit(part, depth);
      };
      collect({ children });
      add(node, role, depth, { rows });
      return;
    }
    if (role === 'Sect' || role === 'BlockQuote' || role === 'TOC' || role === 'L') {
      children.forEach(child => visit(child, depth + (role === 'L' ? 1 : 0)));
      return;
    }
    if (role === 'LI') {
      const inner = [];
      const own = { ...node, children: [] };
      for (const part of children) {
        const lists = (part.children || []).filter(child => child.role === 'L');
        inner.push(...lists);
        own.children.push({
          ...part,
          children: part.children?.filter(child => child.role !== 'L')
        });
      }
      add(own, role, depth);
      inner.forEach(list => visit(list, depth));
      return;
    }
    if (role === 'Form') {
      add(node, role, depth, { text: node.label || '' });
      return;
    }
    add(node, role || 'P', depth);
    // Fields in a line of text are told after it.
    const fields = part => {
      if (part.role === 'Form') visit(part, depth);
      else part.children?.forEach(fields);
    };
    children.forEach(fields);
  };
  plan.children.forEach(node => visit(node, 0));
  return entries;
}
