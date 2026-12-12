// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The parts of an iFinder hit the project browser shows, built on the server
 * so that no iFinder HTML leaves it (implementation plan 4.3, backend.md 1.8.3,
 * security control C16): the snippets (S3a) and the whole hit of E3
 * (`toHitView`, S3b), which names the members the browser shows and no other.
 *
 * ## What iFinder sends as teasers (read from the iFinder source)
 *
 * - The search service highlights with OpenSearch's `html` encoder, so the
 *   document text in a teaser is HTML-escaped and the only real tags are the
 *   highlight tags (`search/service/.../search/RequestBuilder.java:504-513`).
 * - The highlight tags default to `<em>` and `</em>` (`core/java-api/.../search/Search.java:386-396`);
 *   the public API sets none (`publicapi/SearchController.java:185`, teaser fields
 *   "are not part of the public API"). The searchbar asks for `<mark>`, the
 *   browser does not.
 * - The public API returns them per hit as `metadata.teasers`, a list of
 *   `{ "hit.teaser.<field>": [fragment, …] }` (`publicapi/tools/HitsMapper.java:32-44`,
 *   `Hits.PREFIX_TEASER`); `iFinderService.search` passes that list on as `teasers`.
 *
 * Nothing here trusts that: whatever arrives, the result is text.
 *
 * ## The work is bounded
 *
 * At most {@link MAX_FRAGMENTS_READ} fragments of a hit are read, each cut to
 * {@link MAX_FRAGMENT_INPUT} characters, and every step is linear in what is
 * read: no regular expression here can backtrack over a run of spaces or a
 * run of tags.
 *
 * @module services/integrations/ifinder/hitView
 */
import { stripHiddenCharacters } from '../../../../shared/visibleText.js';
import { isIFinderDocumentId } from '../../../utils/ifinderDocumentId.js';
import { isIFinderFilterValue } from '../../../validators/ifinderBrowserSchema.js';

/**
 * One piece of a snippet: plain text, `match` for the words the search found
 * (S6a contract `IFinderSnippetSegment`). Never HTML.
 *
 * @typedef {Object} SnippetSegment
 * @property {string} text
 * @property {boolean} match
 */

/** Most snippets per hit (plan 4.3). */
export const MAX_SNIPPETS = 3;

/** Longest snippet, in characters (UTF-16 code units) of its segments' text together. */
export const MAX_SNIPPET_CHARS = 300;

/** Marks a snippet that was cut at {@link MAX_SNIPPET_CHARS}. */
const ELLIPSIS = '…';

/**
 * Longest fragment read, in characters (UTF-16 code units; a cut never splits
 * a surrogate pair). A teaser is a few hundred characters, a few more with
 * its references (`&quot;`); the bound only keeps a misconfigured profile
 * (whole-field teasers) cheap.
 */
export const MAX_FRAGMENT_INPUT = 4_000;

/**
 * Most fragments of one hit that are read. Empty fragments count too, so a
 * hit of thousands of empty fragments costs no more than ten.
 */
export const MAX_FRAGMENTS_READ = 10;

/** A comment, up to its `-->` or, unclosed, to the end of the fragment. */
const COMMENT = /<!--[\s\S]*?(?:-->|$)/;

/**
 * A declaration (`<!DOCTYPE …>`) or processing instruction (`<?xml …?>`), up
 * to its `>` or the end of the fragment.
 */
const DECLARATION = /<[!?][^>]*(?:>|$)/;

/** The start of a start or end tag: `<`, an optional `/`, a letter. */
const TAG_OPEN = /<\/?[A-Za-z]/;

/** A double-quoted attribute value, which may hold `>`, up to its quote or the end. */
const DOUBLE_QUOTED_VALUE = /"[^"]*(?:"|$)/;

/** A single-quoted attribute value, which may hold `>`, up to its quote or the end. */
const SINGLE_QUOTED_VALUE = /'[^']*(?:'|$)/;

/** Any other character inside a tag: neither a quote nor the closing `>`. */
const OTHER_TAG_CHARACTER = /[^'">]/;

/** The end of a tag: its `>`, or the end of the fragment. */
const TAG_CLOSE = /(?:>|$)/;

/** A start or end tag: its start, then quoted values or other characters, then its end. */
const TAG_SOURCE = [
  TAG_OPEN.source,
  '(?:',
  [DOUBLE_QUOTED_VALUE, SINGLE_QUOTED_VALUE, OTHER_TAG_CHARACTER]
    .map(part => part.source)
    .join('|'),
  ')*',
  TAG_CLOSE.source
].join('');

/**
 * Markup in a fragment: a comment, a declaration or processing instruction,
 * or a start or end tag whose quoted attribute values may hold `>`. A tag
 * without its closing `>` runs to the end of the fragment, as in an HTML
 * parser, so `<img src=x onerror=…` at the end is dropped, not shown. The
 * alternatives start with different characters, so matching stays linear.
 *
 * Built from the named parts above, in this order; the pattern is the same
 * as the single literal it replaced (`ifinderHitViewEdges.test.js` checks it
 * against that literal for every code point).
 */
export const MARKUP = new RegExp([COMMENT.source, DECLARATION.source, TAG_SOURCE].join('|'), 'g');

/** A highlight start tag, `<em>` (attributes ignored). */
const EM_START = /^<em(?=[\s/>]|$)/i;

/** A highlight end tag, `</em>`. */
const EM_END = /^<\/em(?=[\s/>]|$)/i;

/** A character reference: decimal, hexadecimal or named, with its `;`. */
const ENTITY = /&(?:#(\d{1,8})|#[xX]([0-9A-Fa-f]{1,7})|([A-Za-z][A-Za-z0-9]{1,31}));/g;

/**
 * The named references decoded: those an HTML encoder writes (`&amp;`,
 * `&lt;`, `&gt;`, `&quot;`, `&apos;`) and the common typographic ones. An
 * unknown name stays as it is, as text.
 */
const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
  // Decoded so that `&shy;` does not show as written; the soft hyphen itself is
  // then removed with the other hidden characters.
  shy: '\u00AD',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
  euro: '€',
  sect: '§',
  deg: '°',
  copy: '©',
  reg: '®',
  middot: '·',
  bull: '•',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  ldquo: '“',
  rdquo: '”',
  bdquo: '„',
  laquo: '«',
  raquo: '»'
});

/**
 * Whitespace that `stripHiddenCharacters` would remove as a control or
 * separator character but that separates words: tab, line feed, vertical tab,
 * form feed, carriage return, and the line and paragraph separators.
 * Each becomes a space before the hidden characters go.
 */
const WORD_SEPARATORS = /[\t\n\v\f\r\u2028\u2029]/g;

/**
 * Half of a surrogate pair. With the `u` flag `\p{Cs}` matches only a lone
 * half, never a whole pair (an emoji).
 */
const LONE_SURROGATE = /\p{Cs}/gu;

/** A code point a character reference may not produce. */
function isUnusableCodePoint(codePoint) {
  return codePoint === 0 || (codePoint >= 0xd800 && codePoint <= 0xdfff) || codePoint > 0x10ffff;
}

/**
 * Decodes the character references of a text once: `&amp;lt;` becomes
 * `&lt;`, not `<`. A reference to no character (0, a surrogate, beyond
 * U+10FFFF) becomes U+FFFD; an unknown name stays as written.
 *
 * @param {string} text - Text between tags.
 * @returns {string}
 *
 * @example
 * decodeHtmlEntities('Preise &amp; Konditionen &lt;Stand&gt;'); // 'Preise & Konditionen <Stand>'
 * decodeHtmlEntities('&amp;lt;');                              // '&lt;'
 */
export function decodeHtmlEntities(text) {
  return text.replace(ENTITY, (reference, decimal, hex, name) => {
    if (name !== undefined) {
      return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : reference;
    }
    const codePoint = Number.parseInt(decimal ?? hex, decimal === undefined ? 16 : 10);
    return isUnusableCodePoint(codePoint) ? '\uFFFD' : String.fromCodePoint(codePoint);
  });
}

/**
 * Text without the characters a reader cannot see, and whitespace as one
 * space. Hidden characters are those of `shared/visibleText.js`
 * (`stripHiddenCharacters`): control and format characters (bidirectional
 * overrides, zero-width characters, the soft hyphen, the byte order mark),
 * every default-ignorable code point (variation selectors including U+FE0F,
 * the combining grapheme joiner, the Hangul fillers), private-use characters,
 * the tag block and the Braille blank U+2800. A snippet is search text, so an
 * emoji loses its presentation selector and keeps its picture.
 *
 * Hidden characters go before whitespace collapses: JavaScript's `\s`
 * includes the byte order mark U+FEFF, which would otherwise become a space
 * inside a word. Whitespace that separates words (`WORD_SEPARATORS`) first
 * becomes a space, so that removing it cannot join two words.
 *
 * Run on the fragment before its tags are found (an invisible character
 * between `<` and a letter must not hide a tag that would appear once it is
 * gone), and again on decoded text (a reference such as `&#x202E;`). Lone
 * surrogates are left to {@link tidy}, which removes them once the segments
 * are joined, so that a pair split by a dropped tag is whole again.
 *
 * @param {string} text
 * @returns {string}
 */
function withoutInvisible(text) {
  return stripHiddenCharacters(text.replace(WORD_SEPARATORS, ' ')).replace(/\s+/gu, ' ');
}

/** Text as a snippet shows it: references decoded once, invisible characters gone, whitespace one space. */
function cleanText(raw) {
  return withoutInvisible(decodeHtmlEntities(raw));
}

/**
 * Joins neighbouring segments of the same kind in one pass: a segment that
 * follows a space (or starts the snippet) loses its leading spaces first, and
 * a segment left empty is dropped, so two spaces never meet at a border.
 *
 * @param {SnippetSegment[]} segments - Each text without a run of two spaces.
 * @returns {SnippetSegment[]} New segment objects.
 */
function joinSegments(segments) {
  const joined = [];
  let previousEndsInSpace = true; // trims the start of the snippet
  for (const segment of segments) {
    const text = previousEndsInSpace ? trimStartSpaces(segment.text) : segment.text;
    if (!text) continue;
    const last = joined.at(-1);
    // `match` is always a boolean, so no segment matches a missing `last`.
    if (last?.match === segment.match) last.text += text;
    else joined.push({ text, match: segment.match });
    previousEndsInSpace = text.endsWith(' ');
  }
  return joined;
}

/**
 * A text without its leading spaces (linear, no regular expression).
 * `codePointAt` is U+0020 exactly where the code unit is, so the loop stops
 * at the first non-space unit, a surrogate included.
 */
function trimStartSpaces(text) {
  let start = 0;
  while (start < text.length && text.codePointAt(start) === 0x20) start += 1;
  return start === 0 ? text : text.slice(start);
}

/**
 * A text without its trailing spaces (linear, no regular expression).
 * `codePointAt` is U+0020 exactly where the code unit is (at a low surrogate
 * it returns that unit), so the loop stops at the first non-space unit.
 */
function trimEndSpaces(text) {
  let end = text.length;
  while (end > 0 && text.codePointAt(end - 1) === 0x20) end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

/**
 * Joins neighbouring segments of the same kind, removes lone surrogates once
 * the segments are joined (a pair split by a dropped tag is whole again
 * then; a pair split by a highlight border is two halves and both go),
 * collapses whitespace across segment borders, trims the snippet and drops
 * empty segments. Linear in the length of the text.
 *
 * @param {SnippetSegment[]} segments
 * @returns {SnippetSegment[]}
 */
function tidy(segments) {
  const joined = joinSegments(segments);
  for (const segment of joined) {
    // Removing a lone surrogate between two spaces leaves two spaces.
    segment.text = segment.text.replace(LONE_SURROGATE, '').replace(/ {2,}/g, ' ');
  }
  const kept = joinSegments(joined);
  while (kept.length > 0) {
    const last = kept.at(-1);
    last.text = trimEndSpaces(last.text);
    if (last.text) break;
    kept.pop();
  }
  return kept;
}

/**
 * The first {@link MAX_FRAGMENT_INPUT} characters of a fragment, never ending
 * in the first half of a surrogate pair.
 *
 * @param {string} html
 * @returns {string}
 */
function boundedInput(html) {
  if (html.length <= MAX_FRAGMENT_INPUT) return html;
  // The code unit, not the code point: at the first half of a pair
  // `codePointAt` returns the whole emoji and the cut would split it.
  const code = html.charCodeAt(MAX_FRAGMENT_INPUT - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? MAX_FRAGMENT_INPUT - 1 : MAX_FRAGMENT_INPUT;
  return html.slice(0, end);
}

/**
 * Cuts a snippet to {@link MAX_SNIPPET_CHARS}, ending it with `…`. A cut
 * never splits a surrogate pair.
 *
 * @param {SnippetSegment[]} segments - Tidied.
 * @returns {SnippetSegment[]}
 */
function cut(segments) {
  const total = segments.reduce((sum, segment) => sum + segment.text.length, 0);
  if (total <= MAX_SNIPPET_CHARS) return segments;
  const kept = [];
  let room = MAX_SNIPPET_CHARS - ELLIPSIS.length;
  for (const segment of segments) {
    if (room <= 0) break;
    let end = Math.min(segment.text.length, room);
    // The code unit, not the code point: see `boundedInput`.
    const code = segment.text.charCodeAt(end - 1);
    if (end < segment.text.length && code >= 0xd800 && code <= 0xdbff) end -= 1;
    kept.push({ text: segment.text.slice(0, end), match: segment.match });
    room -= end;
    // The first segment cut short ends the snippet, even when nothing of it is
    // left (a surrogate pair that does not fit): text after it would follow a gap.
    if (end < segment.text.length) break;
  }
  const trimmed = tidy(kept);
  const last = trimmed.at(-1);
  if (last && !last.match) last.text += ELLIPSIS;
  else trimmed.push({ text: ELLIPSIS, match: false });
  return trimmed;
}

/**
 * One teaser fragment as snippet segments. Only `<em>` counts: the text
 * inside it (nested or not, closed or not) is `match: true`; every other tag,
 * comment or declaration is dropped and the text around it kept; character
 * references are decoded once; hidden characters (see `withoutInvisible`)
 * and lone surrogates are removed; whitespace collapses to single spaces; the
 * snippet is trimmed and cut at {@link MAX_SNIPPET_CHARS}. Only the first
 * {@link MAX_FRAGMENT_INPUT} characters of the fragment are read.
 *
 * @param {unknown} html - One fragment of iFinder's teaser HTML; anything but a string gives `[]`.
 * @returns {SnippetSegment[]} Text only; empty when nothing is left to show.
 *
 * @example
 * teaserToSegments('Der <em>Rahmenvertrag</em> regelt &amp; bestimmt');
 * // → [{ text: 'Der ', match: false }, { text: 'Rahmenvertrag', match: true },
 * //    { text: ' regelt & bestimmt', match: false }]
 */
export function teaserToSegments(html) {
  if (typeof html !== 'string' || html.length === 0) return [];
  const source = withoutInvisible(boundedInput(html));
  const segments = [];
  let depth = 0;
  let position = 0;
  const addText = raw => {
    if (raw) segments.push({ text: cleanText(raw), match: depth > 0 });
  };
  for (const markup of source.matchAll(MARKUP)) {
    addText(source.slice(position, markup.index));
    position = markup.index + markup[0].length;
    if (EM_START.test(markup[0])) depth += 1;
    else if (EM_END.test(markup[0])) depth = Math.max(0, depth - 1);
  }
  addText(source.slice(position));
  return cut(tidy(segments));
}

/** The key of the title teasers in a teaser map; skipped, the hit shows its title on its own. */
const TITLE_TEASER_KEY = 'hit.teaser.title';

/** Whether a teaser entry is a map of fields (`{ "hit.teaser.<field>": … }`), not a list. */
function isTeaserMap(entry) {
  return entry !== null && typeof entry === 'object' && !Array.isArray(entry);
}

/**
 * The string values of one field of a teaser map, in order: the first
 * {@link MAX_FRAGMENTS_READ} values of a list (a field that is no list is one
 * value), at most `room` of them. Values that are no string take no place.
 *
 * @param {unknown} value - The field's value.
 * @param {number} room - How many fragments the hit may still read.
 * @returns {string[]}
 */
function fragmentsOfField(value, room) {
  const values = Array.isArray(value) ? value : [value];
  const read = Math.min(values.length, MAX_FRAGMENTS_READ);
  const fragments = [];
  for (let index = 0; index < read && fragments.length < room; index += 1) {
    const fragment = values[index];
    if (typeof fragment === 'string') fragments.push(fragment);
  }
  return fragments;
}

/**
 * The string fragments of one teaser entry, in order, at most `room` of them:
 * a plain string is one fragment; a map gives the fragments of each field but
 * the title (see {@link fragmentsOfField}), and no field is read once `room`
 * is used up. Anything else gives none.
 *
 * @param {unknown} entry
 * @param {number} room - How many fragments the hit may still read; at least 1.
 * @returns {string[]}
 */
function fragmentsOfEntry(entry, room) {
  if (typeof entry === 'string') return [entry];
  if (!isTeaserMap(entry)) return [];
  const fragments = [];
  for (const key of Object.keys(entry)) {
    if (fragments.length >= room) break;
    if (key !== TITLE_TEASER_KEY) {
      fragments.push(...fragmentsOfField(entry[key], room - fragments.length));
    }
  }
  return fragments;
}

/**
 * The first {@link MAX_FRAGMENTS_READ} fragments of a hit's teasers, in
 * order: the public API's `[{ "hit.teaser.<field>": [fragment, …] }]`, or
 * plain strings. Title teasers are skipped: the hit shows its title on its
 * own. No entry is looked at once the limit is reached.
 *
 * @param {unknown} teasers
 * @returns {string[]}
 */
function fragmentsOf(teasers) {
  const entries = Array.isArray(teasers) ? teasers : [teasers];
  const fragments = [];
  for (const entry of entries) {
    if (fragments.length >= MAX_FRAGMENTS_READ) break;
    const room = MAX_FRAGMENTS_READ - fragments.length;
    fragments.push(...fragmentsOfEntry(entry, room));
  }
  return fragments;
}

/**
 * The snippets of a hit (E3 `items[].snippets`): at most {@link MAX_SNIPPETS}
 * non-empty snippets of at most {@link MAX_SNIPPET_CHARS} characters each,
 * as text segments, from the first {@link MAX_FRAGMENTS_READ} fragments. No
 * iFinder HTML survives.
 *
 * @param {unknown} teasers - The hit's `teasers` as `iFinderService.search` returns them.
 * @returns {SnippetSegment[][]}
 *
 * @example
 * teasersToSegments([{ 'hit.teaser.content': ['… <em>Rahmenvertrag</em> Nr. 2024-117 …'] }]);
 * // → [[{ text: '… ', match: false }, { text: 'Rahmenvertrag', match: true },
 * //     { text: ' Nr. 2024-117 …', match: false }]]
 */
export function teasersToSegments(teasers) {
  const snippets = [];
  for (const fragment of fragmentsOf(teasers)) {
    if (snippets.length >= MAX_SNIPPETS) break;
    const segments = teaserToSegments(fragment);
    if (segments.length > 0) snippets.push(segments);
  }
  return snippets;
}

/**
 * The file types the browser tells apart (S6a contract `FILE_TYPES`). The
 * client maps each to a tile and a label.
 */
export const FILE_TYPES = Object.freeze([
  'pdf',
  'word',
  'excel',
  'powerpoint',
  'email',
  'web',
  'image',
  'other'
]);

/** The file type of a media type, by its exact value (lower case, parameters removed). */
const FILE_TYPE_BY_MEDIA_TYPE = Object.freeze({
  'application/pdf': 'pdf',
  'application/msword': 'word',
  'application/rtf': 'word',
  'text/rtf': 'word',
  'application/vnd.oasis.opendocument.text': 'word',
  'application/vnd.ms-excel': 'excel',
  'text/csv': 'excel',
  'application/vnd.oasis.opendocument.spreadsheet': 'excel',
  'application/vnd.ms-powerpoint': 'powerpoint',
  'application/vnd.oasis.opendocument.presentation': 'powerpoint',
  'message/rfc822': 'email',
  'application/vnd.ms-outlook': 'email',
  'text/html': 'web',
  'application/xhtml+xml': 'web'
});

/**
 * The file type of a media type that names a family (`…wordprocessingml…`,
 * `image/…`), checked in this order after {@link FILE_TYPE_BY_MEDIA_TYPE}.
 */
const FILE_TYPE_BY_MEDIA_PREFIX = Object.freeze([
  ['application/vnd.openxmlformats-officedocument.wordprocessingml', 'word'],
  ['application/vnd.ms-word', 'word'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml', 'excel'],
  ['application/vnd.ms-excel', 'excel'],
  ['application/vnd.openxmlformats-officedocument.presentationml', 'powerpoint'],
  ['application/vnd.ms-powerpoint', 'powerpoint'],
  ['image/', 'image']
]);

/** The file type of a file name extension, when the media type says nothing. */
const FILE_TYPE_BY_EXTENSION = Object.freeze({
  pdf: 'pdf',
  doc: 'word',
  docx: 'word',
  docm: 'word',
  dot: 'word',
  dotx: 'word',
  odt: 'word',
  rtf: 'word',
  xls: 'excel',
  xlsx: 'excel',
  xlsm: 'excel',
  ods: 'excel',
  csv: 'excel',
  ppt: 'powerpoint',
  pptx: 'powerpoint',
  pptm: 'powerpoint',
  odp: 'powerpoint',
  msg: 'email',
  eml: 'email',
  htm: 'web',
  html: 'web',
  aspx: 'web',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  tif: 'image',
  tiff: 'image',
  bmp: 'image',
  webp: 'image',
  svg: 'image'
});

/**
 * The browser's file type of a hit (E3 `items[].fileType`): by the media type
 * iFinder indexed, else by the file name's extension, else `other`.
 *
 * @param {unknown} mediaType - e.g. `application/pdf`, `image/png; charset=binary`.
 * @param {unknown} [fileName] - e.g. `Angebot.docx`.
 * @returns {'pdf'|'word'|'excel'|'powerpoint'|'email'|'web'|'image'|'other'}
 *
 * @example
 * fileTypeOf('application/vnd.openxmlformats-officedocument.wordprocessingml.document'); // 'word'
 * fileTypeOf('application/octet-stream', 'Preisblatt.xlsx');                              // 'excel'
 * fileTypeOf('application/zip', 'Archiv.zip');                                            // 'other'
 */
export function fileTypeOf(mediaType, fileName) {
  if (typeof mediaType === 'string') {
    const type = mediaType.split(';')[0].trim().toLowerCase();
    if (Object.hasOwn(FILE_TYPE_BY_MEDIA_TYPE, type)) return FILE_TYPE_BY_MEDIA_TYPE[type];
    const family = FILE_TYPE_BY_MEDIA_PREFIX.find(([prefix]) => type.startsWith(prefix));
    if (family) return family[1];
  }
  if (typeof fileName === 'string') {
    const dot = fileName.lastIndexOf('.');
    const extension = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
    if (Object.hasOwn(FILE_TYPE_BY_EXTENSION, extension)) return FILE_TYPE_BY_EXTENSION[extension];
  }
  return 'other';
}

/**
 * The values of a field of a mapped hit as a list: iFinder keeps every field
 * as a list, and `iFinderService.search` hands a list of one on as its value.
 *
 * @param {unknown} value
 * @returns {unknown[]}
 */
function valuesOf(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * The first value of a field that is a non-empty string, or `null`.
 *
 * @param {...unknown} candidates - Fields to try, in order.
 * @returns {string|null}
 */
function firstText(...candidates) {
  for (const candidate of candidates) {
    const found = valuesOf(candidate).find(value => typeof value === 'string' && value.trim());
    if (found !== undefined) return found;
  }
  return null;
}

/** Longest `title` and `fileName` of a hit, in characters (code points). */
export const MAX_HIT_TITLE_LENGTH = 1_000;

/**
 * Longest creator, source name and folder level of a hit, and longest facet
 * value label, in characters (code points): the longest filter value or folder
 * level a request may send back (`ifinderBrowserSchema.js`, 500).
 */
export const MAX_HIT_LABEL_LENGTH = 500;

/**
 * A text from iFinder as the browser shows it, or `null` when nothing visible
 * is left: the invisible characters of {@link withoutInvisible} gone (control
 * and format characters, bidirectional overrides such as U+202E, zero-width
 * characters, variation selectors), lone surrogates gone, whitespace one
 * space, trimmed, and cut at `maxLength` code points (never half of a pair).
 * `Rechnung\u202Efdp.exe` becomes `Rechnungfdp.exe`: what it really is, not
 * `Rechnungexe.pdf`.
 *
 * The one display cleaner of E3: the hit's `title`, `fileName`, `creators`,
 * `source` and `path` levels, and the labels of the facet values.
 *
 * @param {unknown} value
 * @param {number} maxLength
 * @returns {string|null}
 *
 * @example
 * displayTextOf('Rechnung\u202Efdp.exe', 1000); // 'Rechnungfdp.exe'
 * displayTextOf('\u200B', 1000);                // null
 */
export function displayTextOf(value, maxLength) {
  if (typeof value !== 'string') return null;
  const clean = withoutInvisible(value).replace(LONE_SURROGATE, '').trim();
  if (!clean) return null;
  if (clean.length <= maxLength) return clean;
  return Array.from(clean).slice(0, maxLength).join('').trimEnd();
}

/** A facet value as text, or `null` for one that is none. */
function facetValueText(value) {
  if (typeof value === 'string') return value.trim() ? value : null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** A facet count: a whole number of at least 0 (iFinder may send it as a string), else 0. */
function facetCount(count) {
  const number = typeof count === 'string' && /^\d+$/.test(count) ? Number(count) : count;
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
}

/**
 * One facet value of iFinder as the browser offers it: E3's facet blocks and
 * E4's value list both build their values here, from iFinder's entries as
 * iFinder sent them (E3 from the search's `facets`, E4 through
 * `iFinderService.getFacetValues({ strict: true })`, which drops an entry
 * without a string or numeric `value` and never reads another facet's
 * block). So E4 never offers a value E3 would not, and neither offers one a
 * filter would refuse.
 *
 * - `value` stays as iFinder sent it (a number becomes its text), for the
 *   round trip into a filter; a value a filter would refuse
 *   (`isIFinderFilterValue`: a control, format, bidi or zero-width
 *   character, more than 500 characters) cannot be picked, so it is not
 *   offered: `null`;
 * - `label` is its display text ({@link displayTextOf});
 * - `count` is a whole number of at least 0.
 *
 * @param {unknown} entry - One `{ value, count }` of iFinder's `FacetsResult`.
 * @returns {{value: string, label: string, count: number}|null}
 *
 * @example
 * toFacetValueView({ value: 'PDF', count: '64' }); // { value: 'PDF', label: 'PDF', count: 64 }
 * toFacetValueView({ value: 'Ada​Lovelace', count: 2 }); // null
 */
export function toFacetValueView(entry) {
  const value = facetValueText(entry?.value);
  if (value === null || !isIFinderFilterValue(value)) return null;
  return {
    value,
    label: displayTextOf(value, MAX_HIT_LABEL_LENGTH) ?? value,
    count: facetCount(entry?.count)
  };
}

/**
 * The first value of a field that is visible text once cleaned
 * ({@link displayTextOf}), or `null`.
 *
 * @param {number} maxLength
 * @param {...unknown} candidates - Fields to try, in order.
 * @returns {string|null}
 */
function firstDisplayText(maxLength, ...candidates) {
  for (const candidate of candidates) {
    for (const value of valuesOf(candidate)) {
      const text = displayTextOf(value, maxLength);
      if (text !== null) return text;
    }
  }
  return null;
}

/** The visible texts of a field ({@link displayTextOf}), in order and without repeats. */
function textsOf(value, maxLength = MAX_HIT_LABEL_LENGTH) {
  const texts = valuesOf(value).map(entry => displayTextOf(entry, maxLength));
  return [...new Set(texts.filter(text => text !== null))];
}

/**
 * The size of a file in bytes: the first value that is a whole number of at
 * least 0, given as a number or as digits. Never `contentLength`, which counts
 * the characters of the extracted text.
 *
 * @param {unknown} value
 * @returns {number|null}
 */
function sizeOf(value) {
  for (const entry of valuesOf(value)) {
    const number = typeof entry === 'string' && /^\d+$/.test(entry.trim()) ? Number(entry) : entry;
    if (Number.isSafeInteger(number) && number >= 0) return number;
  }
  return null;
}

/**
 * A date as ISO 8601 in UTC (`2025-12-28T08:00:00.000Z`): an ISO string or an
 * epoch in milliseconds, as iFinder may store it. Anything else is `null`.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function isoDateOf(value) {
  const first = valuesOf(value)[0];
  if (typeof first !== 'string' && typeof first !== 'number') return null;
  const date = new Date(typeof first === 'string' && /^\d+$/.test(first) ? Number(first) : first);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * The folder path of a hit, outermost level first: the deepest
 * `navigationTree` entry (iFinder indexes every prefix of the path, its levels
 * joined by U+001F), else the labels of `sourceLocations`.
 *
 * @param {Object} hit - A hit as `iFinderService.search` maps it.
 * @returns {string[]}
 */
function pathOf(hit) {
  // Split before cleaning: U+001F joins the levels, and the cleaner removes it.
  const levelsOf = entry =>
    entry
      .split('\u001F')
      .map(level => displayTextOf(level, MAX_HIT_LABEL_LENGTH))
      .filter(level => level !== null);
  const entries = valuesOf(hit.navigationTree).filter(entry => typeof entry === 'string');
  let deepest = [];
  for (const entry of entries) {
    const levels = levelsOf(entry);
    if (levels.length > deepest.length) deepest = levels;
  }
  if (deepest.length > 0) return deepest;
  return textsOf(hit.sourceLocations?.label);
}

/**
 * A link the browser may open: an absolute `http:` or `https:` URL, else `null`.
 *
 * @param {...unknown} candidates - Links to try, in order.
 * @returns {string|null}
 */
function httpLinkOf(...candidates) {
  for (const candidate of candidates) {
    for (const value of valuesOf(candidate)) {
      if (typeof value !== 'string') continue;
      try {
        const { protocol } = new URL(value);
        if (protocol === 'http:' || protocol === 'https:') return value;
      } catch {
        // not an absolute URL: the next candidate
      }
    }
  }
  return null;
}

/**
 * One hit of E3 (`items[]`, plan 4.3; S6a contract `IFinderWireHit`), built from
 * a hit as `iFinderService.search` maps it. Only the members below leave the
 * server: no iFinder HTML, no score, no field the browser does not show.
 *
 * - `documentId`, `title` (`''` when iFinder has none), `fileName`, `mediaType`;
 * - `fileType` ({@link fileTypeOf});
 * - `sizeBytes` from the file size (not the text length), `modifiedAt` as ISO 8601;
 * - `creators`, `source` (the iFinder source name), `path` (the folder levels);
 *
 * `title`, `fileName`, `creators`, `source` and the `path` levels are display
 * text ({@link displayTextOf}): without invisible characters such as a
 * right-to-left override, `title` and `fileName` at most
 * {@link MAX_HIT_TITLE_LENGTH} characters, the others at most
 * {@link MAX_HIT_LABEL_LENGTH} each. `documentId` is passed on as iFinder sent
 * it: it is the key a restore and an add send back.
 *
 * - `deepLink`, an absolute `http(s)` URL (the hit's deep link, else its URL);
 * - `snippets` from the teasers ({@link teasersToSegments}).
 *
 * `selectable: false` marks a hit whose `documentId` breaks the one document
 * id rule (`isIFinderDocumentId`): restore and add-to-project refuse such an
 * id, so the browser shows the hit but does not let the user select it. Other
 * hits carry no `selectable` member.
 *
 * `inProject` is the search's to add.
 *
 * @param {Object} hit - One entry of `iFinderService.search(...).results`.
 * @returns {Object|null} `null` for a hit without a document id, which cannot be selected.
 *
 * @example
 * toHitView({ id: 'sp:1', title: 'Rahmenvertrag', mediaType: 'application/pdf',
 *   navigationTree: ['SharePoint', 'SharePoint\u001FEinkauf'], teasers: [] });
 * // → { documentId: 'sp:1', title: 'Rahmenvertrag', fileName: null, mediaType: 'application/pdf',
 * //     fileType: 'pdf', sizeBytes: null, modifiedAt: null, creators: [], source: null,
 * //     path: ['SharePoint', 'Einkauf'], deepLink: null, snippets: [] }
 */
export function toHitView(hit) {
  if (!hit || typeof hit !== 'object') return null;
  const documentId = firstText(hit.id);
  if (!documentId) return null;
  const fileName = firstDisplayText(MAX_HIT_TITLE_LENGTH, hit.filename, hit.file?.name);
  const mediaType = firstText(hit.mediaType);
  return {
    documentId,
    title: firstDisplayText(MAX_HIT_TITLE_LENGTH, hit.title) ?? '',
    fileName,
    mediaType,
    fileType: fileTypeOf(mediaType, fileName),
    sizeBytes: sizeOf(hit.size ?? hit.file?.size),
    modifiedAt: isoDateOf(hit.modificationDate),
    creators: textsOf(hit.creators),
    source: firstDisplayText(MAX_HIT_LABEL_LENGTH, hit.sourceName),
    path: pathOf(hit),
    deepLink: httpLinkOf(hit.deepLink, hit.accessInfo?.deepLink, hit.url),
    snippets: teasersToSegments(hit.teasers),
    // An id outside the one document id rule (a space, a parenthesis, …, as
    // the Indexing API or Confluence Data Center can produce) cannot be
    // restored or added to a project: the browser must not offer the hit for
    // selection. Every other hit carries no such member.
    ...(isIFinderDocumentId(documentId) ? {} : { selectable: false })
  };
}
