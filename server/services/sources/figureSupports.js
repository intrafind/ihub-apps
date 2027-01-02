// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Citations for an answer that names no source.
 *
 * Small models often write no links at all, although they read the pages their
 * answer rests on. The figures of an answer (amounts, rates, dates, versions)
 * are what a reader wants to check, and they can be looked up: a passage whose
 * figures all stand together on a page the model read gets a link to that page.
 * It is the same shape Google's grounding reports (`{ text, urls }`), so the
 * chat, the stored answer and the exports place it the same way.
 *
 * Nothing is guessed: a passage whose figures no page holds stays without a link.
 *
 * @module services/sources/figureSupports
 */
import { resolveCitations } from '../../../shared/sources/citations.js';
import { urlKey } from '../../../shared/sources/url.js';

/** No more links than this in one answer. */
const MAX_SUPPORTS = 8;
/** How far apart on the page the figures of one passage may stand. */
const WINDOW_CHARS = 600;

const MONTHS = [
  ['january', 'jan', 'januar', 'jänner'],
  ['february', 'feb', 'februar'],
  ['march', 'mar', 'märz'],
  ['april', 'apr'],
  ['may', 'mai'],
  ['june', 'jun', 'juni'],
  ['july', 'jul', 'juli'],
  ['august', 'aug'],
  ['september', 'sep', 'sept'],
  ['october', 'oct', 'oktober', 'okt'],
  ['november', 'nov'],
  ['december', 'dec', 'dezember', 'dez']
];
const MONTH_OF = new Map(MONTHS.flatMap((names, i) => names.map(name => [name, i + 1])));
const MONTH = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|');

const FIGURE = new RegExp(
  [
    // 2026-11-12 · 12.11.2026 · 12. November 2026 · November 12, 2026 · November 2026
    String.raw`(?<iso>\b\d{4}-\d{2}-\d{2})`,
    String.raw`(?<![\d.,])(?<de>\d{1,2}\.\s?\d{1,2}\.\s?\d{4})(?!\d)`,
    String.raw`(?<![\d.,])(?<dmy>\d{1,2}(?:st|nd|rd|th|\.)?\s(?:${MONTH})\.?,?\s\d{4})(?!\d)`,
    String.raw`(?<![\p{L}])(?<mdy>(?:${MONTH})\.?\s\d{1,2}(?:st|nd|rd|th)?,?\s\d{4})(?!\d)`,
    // 7 % · 14,60 · 8.850 · 3.5.16
    String.raw`(?<![\p{L}\d.,])(?<num>\d+(?:[.,]\d+)*)(?<pct>\s?(?:%|Prozent\b|percent\b))?`
  ].join('|'),
  'giu'
);

const two = value => String(Number(value)).padStart(2, '0');

/** One figure in the form both spellings share, or null when it says too little to look up. */
function normalize(groups) {
  if (groups.iso) return `d:${groups.iso}`;
  if (groups.de) {
    const [day, month, year] = groups.de.split('.').map(part => part.trim());
    return `d:${year}-${two(month)}-${two(day)}`;
  }
  const worded = groups.dmy || groups.mdy;
  if (worded) {
    const month = MONTH_OF.get(
      worded
        .toLowerCase()
        .match(/\p{L}{3,}/gu)
        .find(w => MONTH_OF.has(w))
    );
    const [first, second] = worded.match(/\d+/g);
    return `d:${second}-${two(month)}-${two(first)}`;
  }
  if (groups.pct) return `p:${groups.num.replace(',', '.')}`;
  const digits = groups.num.replace(/[.,]/g, '');
  // A year or a small whole number stands on every page.
  if (!/[.,]/.test(groups.num) && (digits.length < 3 || /^(19|20)\d\d$/.test(digits))) return null;
  return digits.length < 2 ? null : valueOf(groups.num);
}

/**
 * A number without the signs that only make it readable: `8.850`, `8,850` and `8850` are one
 * amount, `14,60` and `14.60` another one than `1460`. `3.5.16` is a version and keeps its parts.
 */
function valueOf(number) {
  const signs = number.match(/[.,]/g) || [];
  const grouped = (text, sign) => {
    const [head, ...rest] = text.split(sign);
    return /^[1-9]\d{0,2}$/.test(head) && rest.every(part => /^\d{3}$/.test(part));
  };
  if (signs.length === 0) return `n:${number}`;
  const [first] = signs;
  if (signs.every(sign => sign === first)) {
    if (grouped(number, first)) return `n:${number.replaceAll(first, '')}`;
    return signs.length === 1 ? `n:${number.replace(',', '.')}` : `v:${number}`;
  }
  // Two signs: the last one is the decimal point, and the other one may only group.
  const at = number.lastIndexOf(signs.at(-1));
  const whole = number.slice(0, at);
  if (grouped(whole, first)) return `n:${whole.replaceAll(first, '')}.${number.slice(at + 1)}`;
  // Neither: it has to stand on the page exactly as it is.
  return `v:${number}`;
}

/**
 * The figures of a text with their places.
 * @param {string} text
 * @returns {Array<{key: string, at: number}>}
 */
export function figuresOf(text) {
  const found = [];
  for (const match of text.matchAll(FIGURE)) {
    const key = normalize(match.groups);
    if (key) found.push({ key, at: match.index });
  }
  return found;
}

/** A figure that says enough to be looked up; `3.5` or `12,5` only helps to confirm another one. */
const isTelling = key => !key.startsWith('n:') || key.replace(/\D/g, '').length >= 3;

const wordsOf = text =>
  new Set((text.toLowerCase().match(/\p{L}{5,}/gu) || []).filter(word => !MONTH_OF.has(word)));

/**
 * How well a page backs a passage: 0 when it does not hold all its figures close together,
 * else 1 plus the share of the passage's words that stand around them.
 */
function backing(keys, words, page) {
  const places = keys.map(key => page.places.get(key));
  if (places.some(place => !place)) return 0;
  let best = 0;
  for (const at of places[0]) {
    if (!places.every(list => list.some(other => Math.abs(other - at) <= WINDOW_CHARS))) continue;
    const around = page.lower.slice(Math.max(0, at - WINDOW_CHARS), at + WINDOW_CHARS);
    const shared = [...words].filter(word => around.includes(word)).length;
    if (shared > 0) best = Math.max(best, 1 + shared / words.size);
  }
  return best;
}

/** The passages of an answer: lines, and a table row up to its last cell with a figure. */
function passagesOf(answer) {
  const withoutCode = answer.replace(/```[\s\S]*?(```|$)/g, match => match.replace(/[^\n]/g, ' '));
  const passages = [];
  for (const line of withoutCode.split('\n')) {
    // A heading, or a line that only announces what follows.
    if (!line.trim() || /^\s*#/.test(line) || /:\**\s*$/.test(line)) continue;
    if (/^\s*\|/.test(line)) {
      const cells = line.split('|');
      const last = cells.findLastIndex(cell => figuresOf(cell).some(({ key }) => isTelling(key)));
      // With the cells before it: two rows can hold the same figure.
      if (last >= 0) {
        passages.push({
          text: cells
            .slice(0, last + 1)
            .join('|')
            .trimEnd(),
          context: line
        });
      }
    } else {
      passages.push({ text: line.trim(), context: line });
    }
  }
  return passages;
}

/**
 * @param {string} answer - Markdown without a citation
 * @param {Array<{url: string, text: string}>} pages - what the model read, in the order it read it
 * @returns {Array<{text: string, urls: string[]}>} passages in the order of the answer
 */
export function figureSupports(answer, pages) {
  const read = pages.map(page => {
    const places = new Map();
    for (const { key, at } of figuresOf(page.text)) {
      if (!places.has(key)) places.set(key, []);
      places.get(key).push(at);
    }
    return { url: page.url, places, lower: page.text.toLowerCase() };
  });
  const supports = [];
  const told = new Set();
  for (const { text, context } of passagesOf(answer)) {
    if (supports.length >= MAX_SUPPORTS) break;
    const keys = [...new Set(figuresOf(context).map(figure => figure.key))];
    // Every figure once: a summary at the end repeats what has its link already.
    if (!keys.some(key => isTelling(key) && !told.has(key))) continue;
    const words = wordsOf(context);
    let best = { score: 0, url: null };
    for (const page of read) {
      const score = backing(keys, words, page);
      if (score > best.score) best = { score, url: page.url };
    }
    if (!best.url) continue;
    for (const key of keys) told.add(key);
    supports.push({ text, urls: [best.url] });
  }
  return supports;
}

/**
 * The pages and excerpts in the web tool results of a turn: everything in a
 * result that has a URL and a text beside it.
 * @param {Object[]} messages - generic transcript
 * @returns {Array<{url: string, text: string}>}
 */
export function readPages(messages) {
  const pages = [];
  const visit = value => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return undefined;
    if (typeof value.url === 'string') {
      const text = [value.title, value.description, ...(value.snippets || []), value.content]
        .filter(part => typeof part === 'string')
        .join('\n');
      if (text) pages.push({ url: value.url, text });
    }
    return Object.values(value).forEach(visit);
  };
  for (const message of messages) {
    if (message.role !== 'tool' || typeof message.content !== 'string') continue;
    try {
      visit(JSON.parse(message.content));
    } catch {
      // Not a structured result: nothing says which page a text is from.
    }
  }
  return pages;
}

/**
 * Loop seam of a chat: links the figures of an answer that cites none of its sources.
 */
export const figureSupportsSeam = {
  name: 'figure-supports',
  async onAnswer(ctx, { content }) {
    const { items = [], supports = [] } = ctx.sources || {};
    // The model, or its provider's own search, names the sources itself.
    if (items.length === 0 || supports.length > 0) return null;
    if (resolveCitations(content, ctx.sources).cited.length > 0) return null;
    const known = new Set(items.filter(item => item.url).map(item => urlKey(item.url)));
    const pages = readPages(ctx.messages).filter(page => known.has(urlKey(page.url)));
    const found = figureSupports(content, pages);
    if (found.length > 0) {
      await ctx.addSources({ items: [], supports: found }, { step: ctx.iteration });
    }
    return null;
  }
};
