// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Splits a page into numbered units (a sentence, a table row, a form line).
 *
 * The model points at unit numbers instead of copying text, so a quote is always the text of the
 * page, character by character, and its place on the page is known.
 */

const ABBREVIATIONS =
  /(?:^|[\s(])(?:z|B|u|a|d|h|i|S|Nr|Abs|Art|Str|str|bzw|ca|gg|ggf|evtl|Dr|Prof|Hr|Fr|Dipl|Ing|geb|tel|Tel|vgl|usw|etc|inkl|zzgl|Bl|Az|Rn|Ziff|lfd|St|Mio|Mrd|sog|Mr|Mrs|Ms|No|Inc|Ltd|Co|vs|Jan|Feb|Mrz|Apr|Jun|Jul|Aug|Sep|Sept|Okt|Oct|Nov|Dez|Dec|KHK|POK|PHK|KOK|p|m|e|g|Mo|Di|Mi|Do|Fr|Sa|So)\.$/;

const isTableRow = line => (line.trim().match(/\S(?:\s{2,}|\t)\S/g) || []).length >= 2;
const isWideGap = line => /\S\s{4,}\S/.test(line.trim());
const isBlank = line => line.trim() === '';
const isField = line => /^\s*[\p{L}][\p{L}\p{N} ./()-]{1,40}:(\s|$)/u.test(line);
const isBullet = line => /^\s*(?:[-–•*]|\d{1,3}[.)]|[a-z]\))\s+/.test(line);

/** Where sentences end inside one block; returns end offsets relative to the block. */
function sentenceEnds(text) {
  const ends = [];
  const pattern = /[.!?]["“”»«']?(?=\s+\S)/g;
  let match;
  while ((match = pattern.exec(text))) {
    const end = match.index + match[0].length;
    const before = text.slice(0, match.index + 1);
    const next = text.slice(end).trimStart()[0] || '';
    if (match[0][0] === '.') {
      if (/\d\.$/.test(before) && !/\d{4}\.$/.test(before)) continue; // "14. März", "3. Stock"
      if (ABBREVIATIONS.test(before)) continue;
      if (/(?:^|\s)\p{L}\.$/u.test(before)) continue; // initials
    }
    if (/\p{Ll}/u.test(next)) continue;
    ends.push(end);
  }
  ends.push(text.length);
  return ends;
}

/**
 * @param {string} text - text of one page
 * @returns {Array<{ n: number, paragraph: number, start: number, end: number, text: string }>}
 */
export function splitUnits(text) {
  const units = [];
  let paragraph = 0;
  const add = (start, end) => {
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const clean = raw.trim();
    if (!/[\p{L}\p{N}]/u.test(clean)) return;
    units.push({
      n: units.length + 1,
      paragraph,
      start: start + lead,
      end: start + lead + clean.length,
      text: clean.replace(/(\p{Ll})-\s*\n\s*(\p{Ll})/gu, '$1$2').replace(/\s+/g, ' ')
    });
  };

  let blockStart = null;
  let offset = 0;
  const flush = end => {
    if (blockStart === null) return;
    const block = text.slice(blockStart, end);
    let from = 0;
    for (const stop of sentenceEnds(block)) {
      add(blockStart + from, blockStart + stop);
      from = stop;
    }
    blockStart = null;
  };

  const lines = text.split('\n');
  const widths = lines
    .map(line => line.trimEnd().length)
    .filter(Boolean)
    .sort((a, b) => a - b);
  const width = widths[Math.floor(widths.length * 0.75)] || 0;

  for (const line of lines) {
    const lineEnd = offset + line.length;
    if (isBlank(line)) {
      flush(offset);
      paragraph++;
    } else if (isTableRow(line) || isWideGap(line)) {
      flush(offset);
      add(offset, lineEnd);
    } else {
      if (isField(line) || isBullet(line)) flush(offset);
      if (blockStart === null) blockStart = offset;
      // A line far shorter than the others ends its paragraph: a heading, an address, a last line.
      if (line.trimEnd().length < width * 0.6) flush(lineEnd);
    }
    offset = lineEnd + 1;
  }
  flush(text.length);
  return units;
}

/** A line as compared between pages: without its page number, but with every other number. */
export const plainLine = line =>
  line
    .replace(/\b(Seite|Blatt|Page|S\.|p\.)\s*\d+(?:\s*(?:von|of|\/)\s*\d+)?/gi, '$1 #')
    .replace(/^[\s–-]*\d+(?:\s*\/\s*\d+)?[\s–-]*$/, '#')
    .replace(/\s+/g, ' ')
    .trim();

/** Lines that stand on most pages of a document (letterhead, footer); they say nothing about the matter. */
export function repeatedLines(pages) {
  if (pages.length < 3) return new Set();
  const count = new Map();
  for (const page of pages) {
    const lines = page.text.split('\n').map(plainLine).filter(Boolean);
    // Only at the edges of a page.
    for (const line of new Set([...lines.slice(0, 6), ...lines.slice(-4)]))
      count.set(line, (count.get(line) || 0) + 1);
  }
  return new Set(
    [...count].filter(([, n]) => n >= Math.max(3, pages.length * 0.7)).map(([l]) => l)
  );
}

const PAGE_NUMBER = /^(?:(?:Seite|Blatt|Page|S\.|p\.) )?#$/i;

/** Tells the lines of a document that belong to the paper and not to its text. */
export function marginLines(pages) {
  const repeated = repeatedLines(pages);
  return line => repeated.has(plainLine(line)) || PAGE_NUMBER.test(plainLine(line));
}

/** A text without case, spaces and punctuation, to compare values. */
export const squash = v =>
  String(v)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
