// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The parts of an iFinder hit the project browser shows, built on the server
 * so that no iFinder HTML leaves it (implementation plan 4.3, backend.md 1.8.3,
 * security control C16). This slice (S3a) holds the snippets; the rest of the
 * hit view (`path`, `fileType`, `deepLink`, …) comes with E3 in S3b.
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
 * @module services/integrations/ifinder/hitView
 */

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
 * Longest fragment read, in characters. A teaser is a few hundred characters;
 * the bound only keeps a misconfigured profile (whole-field teasers) cheap.
 */
const MAX_FRAGMENT_INPUT = 20_000;

/**
 * Markup in a fragment: a comment, a declaration or processing instruction,
 * or a start or end tag whose quoted attribute values may hold `>`. A tag
 * without its closing `>` runs to the end of the fragment, as in an HTML
 * parser, so `<img src=x onerror=…` at the end is dropped, not shown. The
 * alternatives start with different characters, so matching stays linear.
 */
const MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<[!?][^>]*(?:>|$)|<\/?[A-Za-z](?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^'">])*(?:>|$)/g;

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
 * Characters a snippet never shows: control characters (`\p{Cc}`) and format
 * characters (`\p{Cf}`: zero-width characters, bidirectional overrides, the
 * soft hyphen), which could hide or reorder what the text looks like.
 */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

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
 * Whitespace as one space, then control and format characters removed. Run
 * on the fragment before its tags are found (an invisible character between
 * `<` and a letter must not hide a tag that would appear once it is gone),
 * and again on decoded text (a reference such as `&#x202E;`).
 */
function withoutInvisible(text) {
  return text.replace(/\s+/gu, ' ').replace(INVISIBLE, '').replace(/\s+/gu, ' ');
}

/** Text as a snippet shows it: references decoded once, invisible characters gone, whitespace one space. */
function cleanText(raw) {
  return withoutInvisible(decodeHtmlEntities(raw));
}

/**
 * Joins neighbouring segments of the same kind, collapses whitespace across
 * segment borders, trims the snippet and drops empty segments.
 *
 * @param {SnippetSegment[]} segments
 * @returns {SnippetSegment[]}
 */
function tidy(segments) {
  const merged = [];
  for (const segment of segments) {
    const last = merged.at(-1);
    if (last && last.match === segment.match) last.text += segment.text;
    else merged.push({ ...segment });
  }
  let previousEndsInSpace = true; // trims the start of the snippet
  for (const segment of merged) {
    if (previousEndsInSpace) segment.text = segment.text.replace(/^ +/, '');
    if (segment.text) previousEndsInSpace = segment.text.endsWith(' ');
  }
  const last = merged.findLast(segment => segment.text);
  if (last) last.text = last.text.replace(/ +$/, '');
  const kept = merged.filter(segment => segment.text);
  // Trimming can leave two segments of one kind side by side.
  return kept.length === merged.length ? kept : tidy(kept);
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
    const code = segment.text.charCodeAt(end - 1);
    if (end < segment.text.length && code >= 0xd800 && code <= 0xdbff) end -= 1;
    kept.push({ text: segment.text.slice(0, end), match: segment.match });
    room -= end;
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
 * references are decoded once; control and format characters are removed;
 * whitespace collapses to single spaces; the snippet is trimmed and cut at
 * {@link MAX_SNIPPET_CHARS}.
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
  const source = withoutInvisible(html.slice(0, MAX_FRAGMENT_INPUT));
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

/**
 * The fragments of a hit's teasers, in order: the public API's
 * `[{ "hit.teaser.<field>": [fragment, …] }]`, or plain strings. Title
 * teasers are skipped: the hit shows its title on its own.
 *
 * @param {unknown} teasers
 * @returns {string[]}
 */
function fragmentsOf(teasers) {
  const entries = Array.isArray(teasers) ? teasers : [teasers];
  const fragments = [];
  for (const entry of entries) {
    if (typeof entry === 'string') {
      fragments.push(entry);
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      for (const [key, value] of Object.entries(entry)) {
        if (key === 'hit.teaser.title') continue;
        const values = Array.isArray(value) ? value : [value];
        fragments.push(...values.filter(fragment => typeof fragment === 'string'));
      }
    }
  }
  return fragments;
}

/**
 * The snippets of a hit (E3 `items[].snippets`): at most {@link MAX_SNIPPETS}
 * non-empty snippets of at most {@link MAX_SNIPPET_CHARS} characters each,
 * as text segments. No iFinder HTML survives.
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
