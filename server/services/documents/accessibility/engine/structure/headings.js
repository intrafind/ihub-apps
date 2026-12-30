// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which texts are headings, and of which level, seen over the whole document.
 * A heading that is missed costs a reader a jump; ten that are none cost the
 * trust in all of them.
 *
 * @module services/documents/accessibility/engine/structure/headings
 */
import { colorOf, isBold, last, mostOf } from './glyphs.js';

const DEEPEST = 6;
/** `§ 1` on a line of its own. */
const PARAGRAPH_ALONE = /^§\s?\d{1,3}\s?[a-z]?$/;
const NUMBERING = /^(\d{1,2}(?:\.\d{1,2}){0,5})\.?\s+(?=[\p{L}„"(])/u;
const CHAPTER =
  /^(?:teil|kapitel|abschnitt|anlage|anhang|artikel|part|chapter|annex|appendix)\s+[\dA-Z]{1,4}\b/i;
const PARAGRAPH = /^§+\s?\d+/;
const CAPTION =
  /^(abb(ildung|\.)?|tab(elle|\.)?|bild|grafik|foto|quelle|figure|fig\.|table|source)\s*\d*[:.\s]|^(hinweis|anmerkung)\s*\d*[:.]/i;
const NO_HEADING =
  /^(\*|seite \d|stand:|datum|tel|fax|e-?mail|www\.|https?:|telefon|herausgeber:?$|isbn)/i;
const DATE =
  /\d{1,2}\.\s?(\d{1,2}\.|jan|feb|mär|apr|mai|jun|jul|aug|sep|okt|nov|dez)|\d{1,2}[.:]\d{2} uhr/i;
const DATE_WORDS =
  /(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|(januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember|bis|von|uhr|und|ab|den|der|jan|feb|mrz|apr|aug|sept?|okt|nov|dez|mo|di|mi|do|fr|sa|so)\b)/gi;

export const MONTH =
  'januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember|january|february|march|may|june|july|october|december';
/** `Town, 3.4.2026`, `Town, May 2026`, `9 bis 18 Uhr`, `Volume 2026`: when, not what. */
const ONLY_WHEN = new RegExp(
  [
    `\\p{Lu}[\\p{L}\\s/.()-]{2,40},?\\s(?:den\\s|im\\s)?(?:\\d{1,2}\\.\\s?\\d{1,2}\\.\\s?\\d{2,4}|(?:\\d{1,2}\\.\\s?)?(?:${MONTH})\\s\\d{4})`,
    '(?:(?:ab|von)\\s)?\\d{1,2}(?:[.:]\\d\\d)?(?:\\s?(?:uhr\\s)?(?:bis|-|–)\\s?\\d{1,2}(?:[.:]\\d\\d)?)?\\s(?:uhr|a\\.?m\\.?|p\\.?m\\.?)',
    '(?:jahrgang|volume|ausgabe|issue)\\s\\d{1,4}(?:\\s?[/|,]\\s?(?:nr\\.?\\s?)?\\d{1,4})?'
  ]
    .map(form => `^(?:${form})$`)
    .join('|'),
  'iu'
);
/** `Mon 3. April …`, `Tuesday, 4.5.`: when something takes place, with or without where. */
const WEEKDAY =
  /^(?:mo|di|mi|do|fr|sa|so|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|sonnabend|(?:mon|tues|wednes|thurs|fri|satur|sun)day)[.,]*\s(?:den\s)?\d{1,2}\.\s?(?:\d|\p{L}{3})/iu;
const ONLY_MONTH = new RegExp(`^(?:${MONTH})\\s\\d{4}$`, 'i');
/** One sentence ends and the next one begins. */
const SENTENCES =
  /(?:\p{Ll}{4,}|\s(?:ist|hat|war|is|was))[.!?]["“”]?\s+["„“]?\p{Lu}\p{Ll}+\s\p{L}/u;

export const textOf = lines =>
  lines
    .map(({ text }) => text)
    .reduce(
      (text, line) =>
        /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(line)
          ? text.slice(0, -1) + line
          : `${text}${text ? ' ' : ''}${line}`,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();

const spelled = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const lettersIn = text => text.match(/\p{L}/gu)?.length || 0;

/** The size most of the running text has. */
function bodyOf(blocks) {
  const sizes = new Map();
  let bold = 0;
  let all = 0;
  for (const { lines } of blocks) {
    for (const line of lines) {
      const size = Math.round(line.size * 4) / 4;
      // Whole lines of a text count more than words that stand alone.
      const weight = line.drawn.length * (lines.length > 1 ? 1.5 : 1);
      sizes.set(size, (sizes.get(size) || 0) + weight);
    }
  }
  const [size] = [...sizes].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [10, 0]);
  for (const { lines } of blocks) {
    for (const line of lines) {
      if (Math.abs(line.size - size) > 0.06 * size) continue;
      all += line.drawn.length;
      if (isBold(line)) bold += line.drawn.length;
    }
  }
  return { size, isBold: bold > 0.5 * all };
}

/** `ERKLÄRUNG on something small`: the big word is the heading. */
function firstWordSize({ drawn, size }) {
  const end = drawn.findIndex((glyph, index) => index > 0 && glyph.isWord);
  const word = drawn.slice(0, end < 0 ? drawn.length : end);
  return word.length > 4 && word.every(glyph => glyph.size > 1.2 * size) ? word[0].size : 0;
}

/** The first text below that is not bold itself: headings can follow each other. */
function textAfter(blocks, index, size) {
  for (let at = index + 1; at < Math.min(blocks.length, index + 4); at += 1) {
    const { lines } = blocks[at];
    if (!isBold(lines[0]) || lines[0].size < 0.95 * size) return blocks[at];
    if (lines.length > 3) return blocks[at];
  }
  return blocks[index + 1];
}

/** What a block looks like, for the comparison with others. */
function styleOf(block) {
  const [line] = block.lines;
  const text = textOf(block.lines);
  const isCapital = lettersIn(text) > 4 && text === text.toUpperCase();
  // The number before bold words can be a plain one.
  const named = line.drawn.findIndex(({ char }) => /\p{L}/u.test(char));
  const words = NUMBERING.test(text) && named > 0 ? { drawn: line.drawn.slice(named) } : line;
  return {
    text,
    size: mostOf([...block.lines.map(({ size }) => size), firstWordSize(line)]),
    isBold: isBold(words) && block.lines.slice(1).every(isBold),
    isCapital,
    color: colorOf(line)
  };
}

function couldBe(block, style, body) {
  const { text } = style;
  const { lines } = block;
  if (block.isAskew || block.isTurned || block.isEntry || block.isNote) return false;
  if (lines.length > 4 || text.length > 220 || (lettersIn(text) < 3 && !PARAGRAPH_ALONE.test(text)))
    return false;
  if (PARAGRAPH_ALONE.test(text)) return !lines[0].drawn[0].isKept;
  if (lettersIn(text) < 0.45 * text.replace(/\s/g, '').length) return false;
  if (new Set(text.toLowerCase().match(/\p{L}/gu)).size < 3) return false;
  // A header that comes back on every page, or an address.
  if (lines[0].drawn[0].isKept || /\b\d{5}\s\p{Lu}/u.test(text)) return false;
  if (CAPTION.test(text) || NO_HEADING.test(text)) return false;
  if (lines.some(({ drawn }) => drawn.some(({ form }) => form))) return false;
  if (block.mark && !['number', 'roman', 'letter', 'capital'].includes(block.mark.kind))
    return false;
  const ratio = style.size / body.size;
  if (
    /[,;]$/.test(text) ||
    (/[.]$/.test(text) && !/\b(etc|ff|u\.\s?a|z\.\s?b)\.$/i.test(text) && ratio < 1.5)
  )
    return false;
  if (/[:]$/.test(text) && ratio < 1.15 && !NUMBERING.test(text)) return false;
  if (/^\p{Ll}/u.test(text) && !block.mark && ratio < 1.5) return false;
  if (
    /\s(und|oder|der|die|das|des|dem|den|von|mit|für|in|im|zu|zur|zum|and|or|of|the|for|with|to)$/.test(
      text
    )
  ) {
    return false;
  }
  if (ratio < 1.6 && DATE.test(text) && lettersIn(text.replace(DATE_WORDS, '')) < 8) return false;
  if (WEEKDAY.test(text)) return false;
  if (ONLY_WHEN.test(text) && !/^(anlage|teil|kapitel|abschnitt|part)/i.test(text)) return false;
  if (SENTENCES.test(text.replace(/[„“"][^„“”"]*[“”"]/g, '')) && text.length > 60 && ratio < 2)
    return false;
  // A quotation, or the first line of one.
  if (/^["„“»]/.test(text) && text.length > 60 && ratio < 1.5) return false;
  // Entries of a table of contents.
  if (lines.length > 1 && lines.filter(line => entryNumber(line)).length > 1) return false;
  // `@` and addresses are no headings.
  return !/\S@\S|www\.|https?:/.test(text);
}

/** The number of a page that stands apart at the end of a line. */
export function entryNumber({ text, drawn, size, isRow }) {
  const found = /^.*\p{L}.*?\s(\d{1,4})$/u.exec(text);
  if (!found) return null;
  const at = drawn.length - found[1].length;
  const gap = drawn[at].u0 - (drawn[at - 1]?.u1 ?? 0);
  return isRow || gap > 1.5 * size ? found[1] : null;
}

/** Headings the bookmarks name, by text. */
function markBookmarks(candidates, bookmarks) {
  const byText = new Map();
  for (const entry of candidates) {
    const key = spelled(entry.style.text);
    if (!byText.has(key)) byText.set(key, []);
    byText.get(key).push(entry);
  }
  let found = 0;
  let at = -1;
  for (const { title, depth } of bookmarks) {
    const key = spelled(title);
    if (key.length < 3) continue;
    const plainKey = spelled(title.replace(NUMBERING, ''));
    const options =
      byText.get(key) ||
      candidates.filter(({ style }) => {
        const own = spelled(style.text);
        return own === plainKey || spelled(style.text.replace(NUMBERING, '')) === plainKey;
      });
    const entry = options.find(({ index }) => index > at) || options[0];
    if (!entry) continue;
    entry.depth = depth;
    at = entry.index;
    found += 1;
  }
  return found;
}

/** How often a style stands for a heading, not for running text. */
function trustedStyles(entries, body, blocks) {
  const styles = new Map();
  for (const entry of entries) {
    const { size, isBold: bold } = entry.style;
    // Bold and numbered is a look of its own.
    const isNumbered = bold && entry.number ? '|number' : '';
    entry.key = `${Math.round(size * 2) / 2}|${bold}|${entry.style.color}${isNumbered}`;
    if (!styles.has(entry.key)) styles.set(entry.key, []);
    styles.get(entry.key).push(entry);
  }
  const all = blocks.length;
  for (const own of styles.values()) {
    const { isBold: bold } = own[0].style;
    const ratio = mostOf(own.map(entry => entry.ratio));
    const isLarger = ratio >= 1.14;
    const followed = own.filter(({ next }) => next).length / own.length;
    const named = own.filter(({ depth }) => depth !== undefined).length;
    const numbered = own.filter(({ number }) => number).length;
    let isTrusted = named >= Math.max(1, 0.3 * own.length);
    if (isLarger) isTrusted ||= own.length < 0.5 * all || own.length <= 3;
    else if (bold && !body.isBold && ratio > 0.92) {
      isTrusted ||= followed >= 0.6 && own.length < 0.4 * all;
    } else if (numbered >= 0.8 * own.length && numbered >= 3 && followed >= 0.7 && ratio > 0.98) {
      isTrusted ||= own.every(({ number }) => number?.includes('.') || bold);
    }
    for (const entry of own) entry.isHeading = isTrusted;
  }
}

/**
 * Sets `level` on the blocks that are headings.
 *
 * @param {Object[]} blocks - Texts outside tables, in reading order.
 * @param {{ title: string, depth: number }[]} bookmarks
 */
export function markHeadings(blocks, bookmarks) {
  if (!blocks.length) return;
  const body = bodyOf(blocks);
  const candidates = [];
  blocks.forEach((block, index) => {
    const style = styleOf(block);
    if (!couldBe(block, style, body)) return;
    const [, number] = NUMBERING.exec(style.text) || [];
    const after = textAfter(blocks, index, style.size);
    // A page can be set in smaller letters than the rest of the file.
    const isLocal =
      style.isBold &&
      (number || block.mark) &&
      after?.lines.length > 1 &&
      !isBold(after.lines[0]) &&
      Math.abs(after.lines[0].size - style.size) < 0.05 * style.size;
    const ratio = isLocal ? Math.max(1, style.size / body.size) : style.size / body.size;
    // A heading has a text: more of the same look below it is a list of names, not a heading.
    const next =
      after &&
      (!isBold(after.lines[0]) || after.lines[0].size < 0.95 * style.size || !style.isBold) &&
      after.lines[0].size < 1.05 * style.size;
    // The last line of a page has nothing to be the heading of.
    const isLast = blocks[index + 1]?.page !== block.page && index + 1 < blocks.length;
    if (isLast && block.isLow && ratio < 1.6) return;
    const isLabel = block.lines.every(({ drawn }) => drawn.every(glyph => glyph.isLabel));
    if (isLabel && ratio < 1.6 && !number && !(style.isBold && ratio >= 1.14)) return;
    candidates.push({ block, index, style, number, ratio, next: Boolean(next) });
  });
  const found = bookmarks.length ? markBookmarks(candidates, bookmarks) : 0;
  const hasDepths = new Set(bookmarks.map(({ depth }) => depth)).size > 1;
  const hasBookmarks = found >= 3 && found >= 0.5 * bookmarks.length;
  if (!hasBookmarks) for (const entry of candidates) entry.depth = undefined;
  const styled = candidates.filter(
    ({ ratio, style, number, depth, block }) =>
      depth !== undefined ||
      ratio >= 1.14 ||
      (style.isBold &&
        !body.isBold &&
        ratio > 0.92 &&
        block.lines.length <= (number ? 4 : 3) &&
        style.text.length < 180) ||
      (number && block.lines.length <= 2 && style.text.length < 110) ||
      (number?.includes('.') && block.lines.length <= 3 && style.text.length < 170)
  );
  trustedStyles(styled, body, blocks);
  const headings = styled.filter(({ isHeading, next, ratio, depth, block, number, style }) => {
    if (!isHeading) return false;
    if (depth !== undefined) return true;
    if (block.isInList && !((number || block.mark) && (style.isBold || ratio >= 1.14)))
      return false;
    // Bold text of the usual size without a text after it is emphasis.
    if (ONLY_MONTH.test(style.text) && (!next || block.page === 0)) return false;
    return ratio >= 1.14 || next;
  });
  // Bookmarks without levels name headings, not their order.
  if (!hasDepths) for (const entry of headings) entry.depth = undefined;
  setLevels(headings);
}

/** Levels by size, weight and numbering; the first is 1 and none is left out. */
function setLevels(headings) {
  if (!headings.length) return;
  const styles = [];
  const weightOf = ({ size, isBold: bold, isCapital }) =>
    size * (bold ? 1.04 : 1) * (isCapital ? 1.02 : 1);
  for (const entry of [...headings].sort((a, b) => weightOf(b.style) - weightOf(a.style))) {
    const weight = weightOf(entry.style);
    const style = last(styles);
    if (style && weight > 0.955 * style.weight) entry.rank = styles.length;
    else {
      styles.push({ weight });
      entry.rank = styles.length;
    }
  }
  // The deepest numbering tells more than half a point of size.
  const rankOf = new Map();
  for (const { number, rank } of headings) {
    if (!number) continue;
    const depth = number.split('.').length;
    if (!rankOf.has(depth)) rankOf.set(depth, []);
    rankOf.get(depth).push(rank);
  }
  let before = 0;
  const base = new Map();
  for (const depth of [...rankOf.keys()].sort((a, b) => a - b)) {
    const ranks = rankOf.get(depth).sort((a, b) => a - b);
    const rank = Math.max(before + 0.5, ranks[Math.floor(ranks.length / 2)]);
    base.set(depth, rank);
    before = rank;
  }
  const open = [];
  for (const { block, number, rank, depth, style } of headings) {
    let raw = rank;
    if (number) raw = Math.max(rank, base.get(number.split('.').length));
    else if (CHAPTER.test(style.text) && base.has(1)) raw = Math.min(rank, base.get(1));
    if (depth !== undefined) raw = depth + 0.25;
    else if (headings.some(entry => entry.depth !== undefined)) raw = nearRaw(headings, rank);
    while (open.length && last(open) >= raw - 1e-6) open.pop();
    open.push(raw);
    block.level = Math.min(DEEPEST, open.length);
    if (PARAGRAPH.test(style.text)) block.isSection = true;
  }
}

/** The depth headings of the same look have in the bookmarks. */
function nearRaw(headings, rank) {
  const same = headings.filter(entry => entry.depth !== undefined && entry.rank === rank);
  if (same.length)
    return same.map(({ depth }) => depth).sort((a, b) => a - b)[Math.floor(same.length / 2)] + 0.25;
  const above = headings.filter(entry => entry.depth !== undefined && entry.rank < rank);
  if (!above.length) return 0;
  return mostOf(above.map(({ depth }) => depth)) + 0.75;
}
