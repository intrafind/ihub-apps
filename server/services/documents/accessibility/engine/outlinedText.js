// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text that is drawn as shapes on a page with other text: it is read from a picture of its strip of
 * the page, like a scan, and put onto the page as text that is not drawn.
 *
 * @module services/documents/accessibility/engine/outlinedText
 */
import { isDescription } from './chooseStructure.js';
import { sideBySide } from './sideBySide.js';

/** Recognition is this sure of every word of a line, of 100, and so sure of all together. */
const SURE = 70;
const SURE_LINE = 82;
/** A strip has some more lines, or there are too few letters to be sure of any. */
const ROOM = 40;
/** With more strips than this, the page is read from the first to the last one. */
const MOST_STRIPS = 4;
const LOGO_LINES = 3;

const lettersOf = text => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
const middleOf = ([l, b, r, t]) => [(l + r) / 2, (b + t) / 2];
const holds = ([l, b, r, t], [x, y], room = 0) =>
  x >= l - room && x <= r + room && y >= b - room && y <= t + room;

/** Lines the author of the file has given words, such as the description of a logo. */
function isSaid({ page, keys }, old) {
  const own = keys.map(key => old?.keys.get(`${page}:${key}`)).filter(Boolean);
  return own.some(({ alt, actualText }) => actualText?.trim() || (alt && isDescription(alt)));
}

/**
 * Takes what the author has said already from the lines of a plan, and the reason with it.
 *
 * @param {Object} plan - From `planStructure`. Is changed.
 * @param {Object|null} old - From `readOldStructure`.
 */
export function withoutSaid(plan, old) {
  if (!plan.outlined) return;
  const open = plan.outlined.filter(line => !isSaid(line, old));
  const pages = new Set(open.map(({ page }) => page));
  plan.pages.forEach((own, page) => {
    if (!pages.has(page)) own.reasons = own.reasons.filter(code => code !== 'outlined-text');
  });
  plan.outlined = open;
}

/** Strips of a page with all its lines, from the bottom up: `{ bottom, top }`. */
export function stripsOf(lines, [, low, , high]) {
  const strips = [];
  for (const { box } of [...lines].sort((a, b) => a.box[1] - b.box[1])) {
    const before = strips.at(-1);
    const own = { bottom: Math.max(low, box[1] - ROOM), top: Math.min(high, box[3] + ROOM) };
    if (before && own.bottom <= before.top) before.top = Math.max(before.top, own.top);
    else strips.push(own);
  }
  if (strips.length <= MOST_STRIPS) return strips;
  return [{ bottom: strips[0].bottom, top: strips.at(-1).top }];
}

/** The words that stand on a line, when they are sure and as many letters as the line has shapes. */
function wordsOn(line, words) {
  const size = line.box[3] - line.box[1];
  const own = words
    .filter(({ box }) => holds(line.box, middleOf(box), 0.3 * size))
    .sort((a, b) => a.box[0] - b.box[0]);
  if (!own.length || own.some(({ confidence }) => !(confidence >= SURE))) return null;
  const letters = own.reduce((sum, { text }) => sum + lettersOf(text), 0);
  const sure =
    own.reduce((sum, { text, confidence }) => sum + confidence * lettersOf(text), 0) / letters;
  const isWhole = letters >= 0.75 * line.letters && letters <= 1.35 * line.letters + 1;
  return isWhole && sure >= SURE_LINE ? own : null;
}

/**
 * Reads the lines that are drawn as shapes.
 *
 * @param {Object} plan - From `planStructure`.
 * @param {Object[]} pages - From `readDocument`.
 * @param {(page: Object, at: number, total: number, part: Object) => Promise<Object|null>} read
 * @param {number} atOnce - So many pages are read side by side.
 * @returns {Promise<Object[]>} As from `scanOf`, with `shapes`: the keys of the shapes these words
 *   take the place of. Lines that are not sure are left out.
 */
export async function readOutlined(plan, pages, read, atOnce) {
  const byPage = new Map();
  for (const line of plan.outlined || []) {
    // Strips are only drawn of upright pages, and a picture says nothing of its letters.
    if (pages[line.page].rotation || !line.letters) continue;
    if (!byPage.has(line.page)) byPage.set(line.page, []);
    byPage.get(line.page).push(line);
  }
  const open = [...byPage];
  const found = await sideBySide(open, atOnce, async ([index, lines], at) => {
    const page = pages[index];
    const words = [];
    for (const strip of stripsOf(lines, page.pageBox)) {
      const answer = await read(page, at, open.length, strip);
      if (answer && !(answer.turn % 4)) for (const own of answer.lines) words.push(...own.words);
    }
    const said = page.characters.filter(({ code }) => code > 32).map(({ box }) => box);
    const free = words.filter(({ box }) => !said.some(other => holds(other, middleOf(box))));
    let answered = lines.flatMap(line => {
      const own = wordsOn(line, free);
      return own ? [{ line, words: own.map(({ text, box }) => ({ text, box })) }] : [];
    });
    // One path can hold several lines. It goes when all of them were read. A logo of a few lines
    // is read as a whole or stays a picture.
    const unread = lines.filter(line => !answered.some(own => own.line === line));
    const left = new Set(unread.flatMap(({ keys }) => keys));
    const isLogo = ({ block }) => lines.filter(line => line.block === block).length <= LOGO_LINES;
    answered = answered.filter(
      ({ line }) =>
        !line.keys.some(key => left.has(key)) &&
        !(isLogo(line) && unread.some(({ block }) => block === line.block))
    );
    if (!answered.length) return null;
    return {
      page: index,
      turn: 0,
      lines: answered.map(({ words: own }) => ({ words: own })),
      shapes: [...new Set(answered.flatMap(({ line }) => line.keys))]
    };
  });
  return found.filter(Boolean);
}

/** The page as its structure is read: these words as text, without the shapes they were read from. */
export function withOutlinedWords(page, { lines, shapes }) {
  const gone = new Set(shapes);
  const boxes = lines.flatMap(({ words }) => words.map(({ box }) => box));
  const isOwn = ({ text, box }) =>
    text.isInvisible && boxes.some(own => holds(own, middleOf(box), 2));
  const drawn = new Map();
  const shown = text => {
    if (!drawn.has(text)) drawn.set(text, { ...text, isInvisible: false });
    return drawn.get(text);
  };
  const characters = page.characters.map(character =>
    isOwn(character) ? { ...character, text: shown(character.text) } : character
  );
  return {
    ...page,
    characters,
    shapes: page.shapes.filter(({ key }) => !gone.has(key)),
    texts: page.texts.map(text => drawn.get(text) || text)
  };
}
