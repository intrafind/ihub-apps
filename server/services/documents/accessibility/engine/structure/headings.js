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
const STATEMENT = /^(?:ich|wir|i|we)\s\p{Ll}/iu;
const ANSWERS = /[\s□☐☑☒■](?:ja|yes)\b.{0,16}\b(?:nein|no)$/iu;
/** `3 = average`: what a number of a chart or a question stands for. */
const MEANING = /^\d{1,2}\s?=\s?\p{L}/u;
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
    // Some programs write the Greek sign that looks like a semicolon.
    .replaceAll('\u037e', ';')
    .trim();

/** Names of a part of a file that are its heading in any look, alone in their line. */
const STANDING =
  /^(tagesordnung|agenda|vorwort|preface|foreword|inhalt|(table of )?contents|\p{L}*verzeichnis|inhaltsübersicht)\s?:?$/iu;

const spelled = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const lettersIn = text => text.match(/\p{L}/gu)?.length || 0;

/** The size most of the running text has. */
function bodyOf(blocks, tables = []) {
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
  // Where the text of a page stands in its tables, the headings above them are most of the rest.
  for (const { cells } of tables) {
    for (const line of cells.flatMap(cell => cell.blocks.flatMap(({ lines = [] }) => lines))) {
      if (Math.abs(line.size - size) > 0.06 * size) continue;
      all += line.drawn.length;
      if (isBold(line)) bold += line.drawn.length;
    }
  }
  return { size, isBold: bold > 0.5 * all };
}

const sizeOf = ({ lines }) => mostOf(lines.map(({ size }) => size));

/**
 * How much larger the letters of each page would be at the size of the whole file: a page that was
 * made smaller, as for notes in its margin, has the same headings as the others.
 */
function scalesOf(blocks, body) {
  const byPage = new Map();
  const pagesOf = new Map();
  for (const block of blocks) {
    if (!byPage.has(block.page)) byPage.set(block.page, []);
    byPage.get(block.page).push(block);
    const size = Math.round(sizeOf(block) * 5);
    if (!pagesOf.has(size)) pagesOf.set(size, new Set());
    pagesOf.get(size).add(block.page);
  }
  const isKnown = (size, page) =>
    [-1, 0, 1].some(more => {
      const pages = pagesOf.get(Math.round(size * 5) + more);
      return pages && pages.size > (pages.has(page) ? 1 : 0);
    });
  const scales = new Map();
  for (const [page, own] of byPage) {
    const lines = own.flatMap(block => block.lines);
    const count = some => some.reduce((sum, { drawn }) => sum + drawn.length, 0);
    const { size } = bodyOf(own);
    const usual = count(lines.filter(line => Math.abs(line.size - size) < 0.06 * size));
    const scale = body.size / size;
    // Every size of the file comes back smaller there, not only that of its text.
    const isSmaller =
      scale > 1.08 &&
      count(lines) > 400 &&
      usual > 0.6 * count(lines) &&
      own
        .map(sizeOf)
        .filter(larger => larger > 1.08 * size)
        .every(larger => isKnown(scale * larger, page) && !isKnown(larger, page));
    scales.set(page, isSmaller ? scale : 1);
  }
  return scales;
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
function styleOf(block, scale) {
  const [line] = block.lines;
  const text = textOf(block.lines);
  const isCapital = lettersIn(text) > 4 && text === text.toUpperCase();
  // The number before bold words can be a plain one.
  const named = line.drawn.findIndex(({ char }) => /\p{L}/u.test(char));
  const words = NUMBERING.test(text) && named > 0 ? { drawn: line.drawn.slice(named) } : line;
  return {
    text,
    size: scale * mostOf([...block.lines.map(({ size }) => size), firstWordSize(line)]),
    isBold: isBold(words) && block.lines.slice(1).every(isBold),
    isCapital,
    color: colorOf(line)
  };
}

function couldBe(block, style, body) {
  const { text } = style;
  const { lines } = block;
  if (block.isAskew || block.isTurned || block.isEntry || block.isNote || block.isSignature)
    return false;
  if (lines.length > 4 || text.length > 220 || (lettersIn(text) < 3 && !PARAGRAPH_ALONE.test(text)))
    return false;
  if (PARAGRAPH_ALONE.test(text)) return !lines[0].drawn[0].isKept;
  if (lettersIn(text) < 0.45 * text.replace(NUMBERING, '').replace(/\s/g, '').length) return false;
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
  if (STANDING.test(text)) return true;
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
  // `I have …`, `… yes no`, and a question with boxes for the answers are to be filled in.
  if (STATEMENT.test(text.replace(NUMBERING, '')) || ANSWERS.test(text)) return false;
  if (MEANING.test(text)) return false;
  if (/^\(.*\)$/.test(text) && ratio < 1.6) return false;
  if (block.isOnForm && /\?$/.test(text) && ratio < 1.6) return false;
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

/** Whether the numbers stand before paragraphs, as in a law: a short one among them is no heading. */
function numbersText(own, blocks) {
  const { size } = own[0].block.lines[0];
  const texts = blocks.filter(
    ({ lines, isEntry }) =>
      !isEntry &&
      Math.abs(lines[0].size - size) < 0.05 * size &&
      !isBold(lines[0]) &&
      /^\d{1,2}(?:\.\d{1,2})+\.?\s/.test(lines[0].text) &&
      (textOf(lines).length > 120 || /[.,;]$/.test(last(lines).text))
  );
  return texts.length > 0.3 * own.length;
}

/** The number before the last one of a heading, and the last one: `3.2.` and `4` of `3.2.4`. */
const placeOf = number => {
  const parts = number.split('.');
  return { value: Number(parts.pop()), parent: parts.join('.') };
};

/**
 * Texts whose number stands between those of headings: `2.6` after `2.5`, `c.` after `b.`. They
 * look like them, or only lack the bold letters or a text below.
 */
function addSiblings(headings, candidates, blocks) {
  const known = new Set(headings);
  const open = candidates.filter(entry => {
    const { block, number, style } = entry;
    if (known.has(entry) || block.lines.length > 2 || style.text.length > 110) return false;
    if (block.lines.some(entryNumber)) return false;
    // A line that ends with a colon says what follows, unless the headings end like this, too.
    if (/:$/.test(style.text) && !headings.some(other => /:$/.test(other.style.text))) return false;
    return number?.includes('.') || (block.mark?.value !== undefined && entry.key);
  });
  if (!open.length) return headings;
  const isBefore = (entry, other) => {
    if (Math.abs(entry.style.size - other.style.size) > 0.08 * entry.style.size) return false;
    if (entry.number?.includes('.')) {
      if (!other.number) return false;
      const [a, b] = [placeOf(entry.number), placeOf(other.number)];
      return a.parent === b.parent && b.value === a.value + (other.index > entry.index ? 1 : -1);
    }
    const [a, b] = [entry.block.mark, other.block.mark];
    if (!b || a.kind !== b.kind || entry.key !== other.key) return false;
    return b.value === a.value + (other.index > entry.index ? 1 : -1);
  };
  const free = new Set(open.filter(entry => entry.style.isBold || !numbersText([entry], blocks)));
  // The one after a text that turned out to be a heading is one, too.
  const all = [...headings];
  for (let from = 0; from < all.length && free.size; from += 1) {
    for (const entry of free) {
      if (isBefore(entry, all[from]) && free.delete(entry)) all.push(entry);
    }
  }
  return all.sort((a, b) => a.index - b.index);
}

/** In the size of the letters: so close stands a table below its heading. */
const TABLE_BELOW = 3.5;

function isOverTable({ page, lines }, tables) {
  const { base, size, u0, u1 } = last(lines);
  return tables.some(
    ({ box, page: own }) =>
      own === page &&
      box?.[3] < base + 0.3 * size &&
      box[3] > base - TABLE_BELOW * size &&
      box[0] < u1 &&
      box[2] > u0
  );
}

/** How often a style stands for a heading, not for running text. */
function trustedStyles(entries, body, blocks, tables) {
  const styles = new Map();
  for (const entry of entries) {
    const { size, isBold: bold } = entry.style;
    // Bold and numbered is a look of its own.
    const isNumbered = bold && entry.number ? '|number' : '';
    entry.key = `${Math.round(size * 2) / 2}|${bold}|${entry.style.color}${isNumbered}`;
    if (!styles.has(entry.key)) styles.set(entry.key, []);
    styles.get(entry.key).push(entry);
  }
  const all = blocks.length + tables.length;
  for (const own of styles.values()) {
    const { isBold: bold } = own[0].style;
    const ratio = mostOf(own.map(entry => entry.ratio));
    const isLarger = ratio >= 1.14;
    // A table right below is what a heading names, as a text is.
    const followed =
      own.filter(({ next, block }) => next || isOverTable(block, tables)).length / own.length;
    const named = own.filter(({ depth }) => depth !== undefined).length;
    const numbered = own.filter(({ number }) => number).length;
    let isTrusted = named >= Math.max(1, 0.3 * own.length);
    // Each with one paragraph below it, and nothing else on the page: half of all texts.
    const isEach =
      own.filter(({ isOverText }) => isOverText).length > 0.9 * own.length &&
      own.length <= 0.5 * all;
    if (isLarger) isTrusted ||= own.length < 0.5 * all || own.length <= 3 || isEach;
    else if (bold && !body.isBold && ratio > 0.92) {
      isTrusted ||= (followed >= 0.6 && own.length < 0.4 * all) || isEach;
    } else if (
      numbered >= 0.8 * own.length &&
      numbered >= 3 &&
      followed >= 0.7 &&
      ratio > 0.98 &&
      !numbersText(own, blocks)
    ) {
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
 * @param {Object[]} [tables]
 */
export function markHeadings(blocks, bookmarks, tables = []) {
  if (!blocks.length) return;
  const body = bodyOf(blocks, tables);
  const scales = scalesOf(blocks, body);
  const candidates = [];
  blocks.forEach((block, index) => {
    const scale = scales.get(block.page);
    const style = styleOf(block, scale);
    if (!couldBe(block, style, body)) return;
    const [, number] = NUMBERING.exec(style.text) || [];
    const size = style.size / scale;
    const after = textAfter(blocks, index, size);
    // A page can be set in smaller letters than the rest of the file.
    const isLocal =
      style.isBold &&
      (number || block.mark) &&
      after?.lines.length > 1 &&
      !isBold(after.lines[0]) &&
      Math.abs(after.lines[0].size - size) < 0.05 * size;
    const ratio = isLocal ? Math.max(1, style.size / body.size) : style.size / body.size;
    // A heading has a text: more of the same look below it is a list of names, not a heading.
    const next =
      after &&
      (!isBold(after.lines[0]) || after.lines[0].size < 0.95 * size || !style.isBold) &&
      after.lines[0].size < 1.05 * size;
    // The last line of a page has nothing to be the heading of.
    const isLast = blocks[index + 1]?.page !== block.page && index + 1 < blocks.length;
    if (isLast && block.isLow && ratio < 1.6) return;
    const isLabel = block.lines.every(({ drawn }) => drawn.every(glyph => glyph.isLabel));
    if (isLabel && ratio < 1.6 && !number && !(style.isBold && ratio >= 1.14)) return;
    const isOverText = Boolean(next) && after.lines.length > 2;
    candidates.push({ block, index, style, number, ratio, next: Boolean(next), isOverText });
  });
  const found = bookmarks.length ? markBookmarks(candidates, bookmarks) : 0;
  const hasDepths = new Set(bookmarks.map(({ depth }) => depth)).size > 1;
  const hasBookmarks = found >= 3 && found >= 0.5 * bookmarks.length;
  if (!hasBookmarks) for (const entry of candidates) entry.depth = undefined;
  // A name that comes again and again is that of a page or of a part of an entry.
  const names = candidates.filter(({ style }) => STANDING.test(style.text));
  const countOf = ({ style }) => names.filter(other => other.style.text === style.text).length;
  // A gazette holds many statutes, each with a `§ 1` of its own, and its `§ 2` after it.
  const paragraphs = candidates.filter(({ style }) => PARAGRAPH_ALONE.test(style.text));
  const numberIn = entry => Number(/\d+/.exec(entry?.style.text || '')?.[0]);
  const isInTurn = entry => {
    const at = paragraphs.indexOf(entry);
    if (at < 0) return false;
    const own = numberIn(entry);
    return numberIn(paragraphs[at - 1]) === own - 1 || numberIn(paragraphs[at + 1]) === own + 1;
  };
  const standing = new Set(
    [...names.filter(entry => countOf(entry) === 1), ...paragraphs.filter(isInTurn)].filter(
      ({ index, block }) => blocks[index + 1]?.page === block.page
    )
  );
  const repeated = new Set(
    names.filter(entry => /:$/.test(entry.style.text) && countOf(entry) > 3)
  );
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
  trustedStyles(styled, body, blocks, tables);
  const seen = candidates.filter(entry => {
    if (standing.has(entry)) return true;
    if (repeated.has(entry)) return false;
    const { isHeading, next, ratio, depth, block, number, style } = entry;
    if (!isHeading) return false;
    if (depth !== undefined) return true;
    if (block.isInList && !((number || block.mark) && (style.isBold || ratio >= 1.14)))
      return false;
    // Bold text of the usual size without a text after it is emphasis.
    if (ONLY_MONTH.test(style.text) && (!next || block.page === 0)) return false;
    return ratio >= 1.14 || next;
  });
  const labels = new Set([...labelsIn(seen, blocks), ...entriesIn(seen, blocks)]);
  const headings = addSiblings(
    seen.filter(entry => !labels.has(entry)),
    candidates.filter(entry => !labels.has(entry)),
    blocks
  );
  // Bookmarks without levels name headings, not their order.
  if (!hasDepths) for (const entry of headings) entry.depth = undefined;
  setLevels(headings);
  paragraphs.forEach((entry, at) => {
    const before = paragraphs[at - 1];
    if (!entry.block.level || !before?.block.level) return;
    if (numberIn(entry) === numberIn(before) + 1) entry.block.level = before.block.level;
  });
}

/**
 * The names on a form that is set in larger letters than its hints: many short lines of one plain
 * look on a page, and hardly one of them has a text below it.
 */
function labelsIn(headings, blocks) {
  const looks = new Map();
  for (const entry of headings) {
    const { block, style, number, ratio, depth } = entry;
    if (style.isBold || number?.includes('.') || depth !== undefined || ratio >= 1.6) continue;
    const key = `${block.page}|${entry.key}`;
    if (!looks.has(key)) looks.set(key, []);
    looks.get(key).push(entry);
  }
  const hasText = ({ index, block }) => {
    const next = blocks[index + 1];
    return next?.kind === 'text' && next.page === block.page && textOf(next.lines).length > 60;
  };
  return new Set(
    [...looks.values()]
      .filter(own => own.length > 5 && own.filter(hasText).length < 0.25 * own.length)
      .flat()
  );
}

const ENTRY_KINDS = new Set(['letter', 'roman']);

/**
 * `i. fees;`, `ii. other costs;`, `iii. the sum`: where one of the marked texts that follow each
 * other goes on behind a `;` or `,`, all of them are entries, in letters of any size.
 */
function entriesIn(headings, blocks) {
  const isEntry = (block, like) =>
    block?.kind === 'text' &&
    block.page === like.page &&
    ENTRY_KINDS.has(block.mark?.kind) &&
    Math.abs(block.lines[0].size - like.lines[0].size) < 0.02 * like.lines[0].size;
  const goesOn = ({ lines }) => /[;,]$/.test(textOf(lines));
  const found = headings.filter(({ block, index, depth }) => {
    if (depth !== undefined || !ENTRY_KINDS.has(block.mark?.kind)) return false;
    if (block.lines.every(isBold)) return false;
    const run = [];
    for (let at = index - 1; isEntry(blocks[at], block); at -= 1) run.push(blocks[at]);
    for (let at = index + 1; isEntry(blocks[at], block); at += 1) run.push(blocks[at]);
    return run.some(goesOn);
  });
  return new Set(found);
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
