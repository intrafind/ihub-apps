/**
 * @jest-environment node
 */
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Wording lint: the words iHub does not use (docs/glossary.md, "Words iHub does not use") must not
 * appear in text a user or an admin reads.
 *
 * The list is `shared/retired-words.json`. It is not in `shared/i18n/`, because the server reads
 * every JSON file in that folder as a UI language. For each word the test reads
 *
 * - scope `ui`: every text in `shared/i18n/en.json` and `de.json` (the files named by the word's
 *   `lang`), and `name` and `description` of every feature in `server/featureRegistry.js`;
 * - scope `docs`: the prose of every page under `docs/`, as the Markdown lexer of the docs viewer
 *   reads it (not code blocks, inline code or HTML `<code>`, HTML comments and tags, link
 *   reference definitions or link targets; character references decoded), a paragraph at a time
 *   so that a phrase broken over two lines is found, except the release notes and the glossary
 *   itself. Only words with one meaning carry this scope:
 *   "worker", "job" and "thread" are ordinary words in technical docs.
 *
 * A word matches at word boundaries and without regard to case: "job" finds "Jobs" and "job-id",
 * not "jobless". `{{placeholders}}` are not text and are skipped. Keys are not checked, nor are
 * code identifiers or the tool descriptions a model reads.
 *
 * When this fails on a text you wrote: use the word the message names. If the word has another
 * meaning in that text ("Job title"), add the key to the word's `allowKeys`.
 *
 * Text that predates the list is recorded in `retired-words-baseline.json`, by word and place.
 * That file can only shrink:
 *
 * - a hit that is not listed fails;
 * - a listed place that no longer has the word fails, so it cannot come back unnoticed;
 * - the number of listed places must equal `BASELINE_SIZE`. Removing an entry therefore means
 *   lowering that number in the same commit, and the freed place cannot be filled again later.
 *   Never raise the number.
 *
 * After rewording a listed text, write the file again and lower `BASELINE_SIZE` to the number the
 * failing size test names:
 *
 *   UPDATE_RETIRED_WORDS_BASELINE=1 npx jest --config tests/config/jest.config.js \
 *     tests/unit/client/retired-words.test.jsx
 *
 * The run only removes places: it writes nothing while a text holds a word in a place the file
 * does not list. What no test can see is a hand edit that removes one place and adds another in
 * the same commit; that shows in the diff of the file, where a new line is never right.
 *
 * The glossary shows the same list; the last tests keep page and file identical and check that
 * every term the glossary defines is on a page of the product.
 */
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { Lexer } from 'marked';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';
import retiredWords from '../../../shared/retired-words.json';
import { featureRegistry } from '../../../server/featureRegistry.js';
import { listDocPages, splitFrontMatter } from '../../../server/utils/docsLibrary.js';
import { appRoutes, matchRoute } from '../../utils/appRoutes.js';
import { resolveRefs } from './helpers/i18nMock';
import baselineOnDisk from './retired-words-baseline.json';

/** The number of places the baseline lists. It only goes down, together with the file. */
const BASELINE_SIZE = 27;

const repoRoot = path.resolve(__dirname, '../../..');
const docsDir = path.join(repoRoot, 'docs');
const baselinePath = path.join(__dirname, 'retired-words-baseline.json');

const LANGS = ['en', 'de'];
const SCOPES = ['ui', 'docs'];
const LETTER = '[\\p{L}\\p{N}_]';

/** The options of the docs viewer's lexer (`renderMarkdown` in client/src/config/marked.config.js). */
const DOCS_MARKDOWN = { gfm: true };

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const byCodeUnit = (a, b) => Number(a > b) - Number(a < b);

/** The expression that finds a word: its `match`, or the word and its plural with "s". */
function matcher(entry) {
  const body = entry.match ?? `${escapeRegExp(entry.word)}s?`;
  return new RegExp(`(?<!${LETTER})(?:${body})(?!${LETTER})`, 'iu');
}

const langsOf = entry => (entry.lang === '*' ? LANGS : [entry.lang]);

/** Every text of a locale object as `[dotted.key, text]`. */
function leafTexts(node, prefix = '') {
  if (typeof node === 'string') return [[prefix, node]];
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, value]) =>
    leafTexts(value, prefix ? `${prefix}.${key}` : key)
  );
}

/** A UI text without its `{{placeholders}}`, which name variables and are never shown. */
const shownText = text => text.replace(/\{\{[^}]*\}\}/g, ' ');

/** What stands in for inline code: not a space, so no phrase is found across it. */
const CODE = ' \u0000 ';

/**
 * Character references the docs use, by name. A name not listed stays as written; numeric
 * references are all decoded.
 */
const NAMED_REFERENCES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  shy: '\u00ad',
  zwnj: '\u200c',
  zwj: '\u200d',
  hyphen: '\u2010',
  ndash: '\u2013',
  mdash: '\u2014',
  minus: '\u2212',
  hellip: '\u2026',
  middot: '\u00b7',
  bull: '\u2022',
  lsquo: '\u2018',
  rsquo: '\u2019',
  sbquo: '\u201a',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bdquo: '\u201e',
  laquo: '\u00ab',
  raquo: '\u00bb',
  auml: '\u00e4',
  ouml: '\u00f6',
  uuml: '\u00fc',
  Auml: '\u00c4',
  Ouml: '\u00d6',
  Uuml: '\u00dc',
  szlig: '\u00df',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  euro: '\u20ac'
};

/**
 * Text with its character references (`&nbsp;`, `&amp;`, `&#160;`, `&#x2D;`) replaced by the
 * characters they stand for. The result is text: a decoded `<` is never read as a tag.
 */
const decodeReferences = text =>
  text.replace(
    /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));/g,
    (ref, dec, hex, name) => {
      if (name) return Object.hasOwn(NAMED_REFERENCES, name) ? NAMED_REFERENCES[name] : ref;
      const code = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
      const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return valid ? String.fromCodePoint(code) : '\ufffd';
    }
  );

/** Elements whose content is code or no text: one `CODE` barrier, their content not read. */
const CODE_ELEMENTS = new Set(['pre', 'code', 'script', 'style', 'textarea']);
/** Inline elements that add nothing to their text: `sub<span>-task</span>` reads "sub-task". */
const INLINE_ELEMENTS = new Set(
  [
    'a abbr b bdi bdo cite data del dfn em font i ins kbd mark',
    's samp small span strong sub sup time u var wbr'
  ]
    .join(' ')
    .split(' ')
);
/** Elements that start a block of their own: no phrase is found across them. */
const BLOCK_ELEMENTS = new Set(
  [
    'address article aside blockquote caption center details dialog dd div dl dt fieldset',
    'figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre',
    'section summary table tbody td tfoot th thead tr ul'
  ]
    .join(' ')
    .split(' ')
);

/**
 * The parts of an HTML fragment, in order: `{ text }` (not yet decoded), `{ tag, closing }`,
 * `{ code, element }` for a code element and its content (to its end tag, or to the end), and
 * `{ other: true }` for a comment, a declaration or a processing instruction. A quoted attribute
 * value may hold `>`. A `<` that starts no tag is text.
 */
function htmlParts(html) {
  const parts = [];
  let text = '';
  let i = 0;
  const flush = () => {
    if (text) parts.push({ text });
    text = '';
  };
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      text += html.slice(i);
      break;
    }
    text += html.slice(i, lt);
    const rest = html.slice(lt);
    if (rest.startsWith('<!--')) {
      flush();
      parts.push({ other: true });
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    const tag = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)/.exec(rest);
    if (!tag && !/^<[!?]/.test(rest)) {
      text += '<';
      i = lt + 1;
      continue;
    }
    // The end of the tag: the first `>` outside a quoted attribute value.
    let j = lt + (tag ? tag[0].length : 2);
    let quote = null;
    let previous = '';
    for (; j < html.length; j += 1) {
      const c = html[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if ((c === '"' || c === "'") && previous === '=') {
        quote = c;
      } else if (c === '>') {
        break;
      }
      if (!/\s/.test(c)) previous = c;
    }
    i = Math.min(j + 1, html.length);
    flush();
    if (!tag) {
      parts.push({ other: true });
      continue;
    }
    const name = tag[2].toLowerCase();
    const closing = tag[1] === '/';
    if (!closing && CODE_ELEMENTS.has(name)) {
      const end = new RegExp(`</${name}\\s*>`, 'i').exec(html.slice(i));
      parts.push({ code: end ? html.slice(i, i + end.index) : html.slice(i), element: name });
      i = end ? i + end.index + end[0].length : html.length;
      continue;
    }
    parts.push({ tag: name, closing });
  }
  flush();
  return parts;
}

/** What a tag shows in running text: nothing for inline markup, else a space. */
const tagText = name => (INLINE_ELEMENTS.has(name) ? '' : ' ');

/**
 * What a tag or a comment shows in running text: a tag as `tagText`; a comment, a declaration or
 * a processing instruction nothing, as the viewer shows none of them (`sub<!-- x -->-task` reads
 * "sub-task").
 */
const partText = part => (part?.tag ? tagText(part.tag) : part?.other ? '' : ' ');

/** The code element an inline HTML token opens (`<code>`), or undefined. */
function opensCode(token) {
  if (token.type !== 'html') return undefined;
  const [part] = htmlParts(token.text);
  return part?.element;
}

/** Whether an inline token is the end tag of `name` (`</code>`). */
function closes(token, name) {
  if (token.type !== 'html') return false;
  const [part] = htmlParts(token.text);
  return part?.tag === name && part.closing;
}

/**
 * The text of inline tokens as a reader sees it: link and emphasis text without their markup,
 * no link targets, character references decoded. Inline code and an HTML code element
 * (`<code>…</code>`) become `CODE`, or, with `keepCode`, their own words. Inline HTML such as
 * `<span>` and a comment add nothing; other tags, line breaks and checkboxes stand for a space.
 */
function inlineText(tokens = [], { keepCode = false } = {}) {
  let out = '';
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const codeElement = opensCode(token);
    if (codeElement) {
      // marked gives `<code>`, its content and `</code>` as tokens of their own.
      let end = i + 1;
      while (end < tokens.length && !closes(tokens[end], codeElement)) end += 1;
      out += keepCode ? inlineText(tokens.slice(i + 1, end), { keepCode }) : CODE;
      i = end;
      continue;
    }
    switch (token.type) {
      case 'codespan':
        out += keepCode ? token.text : CODE;
        break;
      case 'html': {
        const [part] = htmlParts(token.text);
        out += partText(part);
        break;
      }
      case 'checkbox':
      case 'br':
        out += ' ';
        break;
      case 'image':
      case 'escape':
        out += token.text;
        break;
      case 'text':
        out += token.tokens ? inlineText(token.tokens, { keepCode }) : decodeReferences(token.text);
        break;
      default:
        out += token.tokens ? inlineText(token.tokens, { keepCode }) : (token.text ?? '');
    }
  }
  return out;
}

const collapse = text => text.replace(/\s+/g, ' ').trim();

/**
 * The texts an HTML block shows, one per block element (a paragraph, a list item, a cell):
 * without comments, tags, and the content of the elements that hold code or no text (`pre`,
 * `code`, `script`, `style`, `textarea`), with character references decoded.
 */
function htmlBlockTexts(html) {
  const texts = [''];
  for (const part of htmlParts(html)) {
    if (part.tag && BLOCK_ELEMENTS.has(part.tag)) texts.push('');
    else if (part.text !== undefined) texts[texts.length - 1] += decodeReferences(part.text);
    else if (part.code !== undefined) texts[texts.length - 1] += CODE;
    else texts[texts.length - 1] += partText(part);
  }
  return texts;
}

/**
 * The prose of a Markdown page, one entry per paragraph, list item text, table cell or heading,
 * with the heading it stands under, read by the Markdown lexer the docs viewer renders with
 * (marked, GFM). A paragraph is one entry, so a phrase broken over two lines is found. Not
 * prose: code blocks, inline code and HTML code elements (a barrier no phrase is found across),
 * HTML comments and tags, link reference definitions and link targets. The text of HTML is
 * prose, one entry per block element. The front-matter `description` and `title`, which the
 * viewer shows above the page, are prose without a heading.
 */
function proseWithHeadings(page) {
  const { meta, body } = splitFrontMatter(page);
  const blocks = [];
  let heading = '';
  for (const field of ['title', 'description']) {
    if (meta[field]) blocks.push({ heading, text: meta[field] });
  }
  const add = tokens => {
    const text = collapse(inlineText(tokens));
    if (text) blocks.push({ heading, text });
  };
  const walk = tokens => {
    for (const token of tokens) {
      switch (token.type) {
        case 'heading':
          // The heading names the place, so it keeps the words of its inline code.
          heading = collapse(inlineText(token.tokens, { keepCode: true }));
          add(token.tokens);
          break;
        case 'paragraph':
          add(token.tokens);
          break;
        case 'text':
          // The text of a tight list item: inline tokens, or plain text.
          add(token.tokens ?? [token]);
          break;
        case 'blockquote':
          walk(token.tokens);
          break;
        case 'list':
          for (const item of token.items) walk(item.tokens);
          break;
        case 'table':
          for (const cell of [...token.header, ...token.rows.flat()]) add(cell.tokens);
          break;
        case 'html':
          // An HTML block shows its text, a block element at a time.
          for (const part of htmlBlockTexts(token.text)) {
            const text = collapse(part);
            if (text) blocks.push({ heading, text });
          }
          break;
        default:
          // code, def, hr, space: not prose.
          break;
      }
    }
  };
  walk(Lexer.lex(body, DOCS_MARKDOWN));
  return blocks;
}

/**
 * Where the retired words occur.
 *
 * @param {Array<object>} words entries of `shared/retired-words.json`
 * @param {{ locales: Record<string, object>, features: Array<object>, docs: Array<[string, string]> }} sources
 *   `docs` as `[page, markdown]`; `areas` the key prefixes an entry with an `area` is checked in
 * @returns {Record<string, string[]>} word → sorted places: `en:some.key`,
 *   `features:<id>.description.de`, `docs:<page>#<heading>`
 */
function findHits(words, { locales = {}, features = [], docs = [], areas = retiredWords.areas }) {
  const hits = {};
  for (const entry of words) {
    const expression = matcher(entry);
    const allowed = new Set(entry.allowKeys ?? []);
    const places = new Set();
    const prefixes = entry.area ? areas[entry.area].keys : null;
    if (entry.scopes.includes('ui')) {
      for (const lang of langsOf(entry)) {
        for (const [key, text] of leafTexts(locales[lang])) {
          if (prefixes && !prefixes.some(prefix => key.startsWith(prefix))) continue;
          if (!allowed.has(key) && expression.test(shownText(text))) places.add(`${lang}:${key}`);
        }
        for (const feature of entry.area ? [] : features) {
          for (const field of ['name', 'description']) {
            const text = feature[field]?.[lang];
            if (typeof text === 'string' && expression.test(text)) {
              places.add(`features:${feature.id}.${field}.${lang}`);
            }
          }
        }
      }
    }
    if (entry.scopes.includes('docs')) {
      for (const [page, markdown] of docs) {
        for (const { heading, text } of proseWithHeadings(markdown)) {
          if (expression.test(text)) places.add(`docs:${page}${heading ? `#${heading}` : ''}`);
        }
      }
    }
    if (places.size > 0) hits[entry.word] = [...places].sort(byCodeUnit);
  }
  return hits;
}

/** Hits the baseline does not list, as one line each. */
function unlistedHits(hits, listed, words) {
  return Object.entries(hits).flatMap(([word, places]) => {
    const use = words.find(entry => entry.word === word)?.use;
    return places
      .filter(place => !(listed[word] ?? []).includes(place))
      .map(place => `"${word}" in ${place}. Write instead: ${use}`);
  });
}

/** Baseline entries that no longer have the word, as one line each. */
function staleEntries(hits, listed) {
  return Object.entries(listed).flatMap(([word, places]) =>
    places
      .filter(place => !(hits[word] ?? []).includes(place))
      .map(place => `${word}: remove ${place} from retired-words-baseline.json`)
  );
}

/** A baseline as the text of its file, laid out the way Prettier keeps it. */
function baselineText(record) {
  const entries = Object.entries(record);
  if (entries.length === 0) return '{}\n';
  const lines = entries.map(([word, places], i) => {
    const comma = i < entries.length - 1 ? ',' : '';
    const oneLine = `  ${JSON.stringify(word)}: [${places.map(place => JSON.stringify(place)).join(', ')}]${comma}`;
    if (oneLine.length <= 100) return oneLine;
    const each = places.map(place => `    ${JSON.stringify(place)}`).join(',\n');
    return `  ${JSON.stringify(word)}: [\n${each}\n  ]${comma}`;
  });
  return `{\n${lines.join('\n')}\n}\n`;
}

const placeCount = record => Object.values(record).reduce((sum, places) => sum + places.length, 0);

/**
 * What is wrong with the size of a baseline, or null. The size is pinned, not capped: a cap that
 * stays behind when the file shrinks leaves room for new places.
 */
function sizeProblem(record, size) {
  const count = placeCount(record);
  if (count === size) return null;
  return count < size
    ? `The baseline lists ${count} places, BASELINE_SIZE is ${size}. Lower BASELINE_SIZE to ${count}.`
    : `The baseline lists ${count} places, BASELINE_SIZE is ${size}. The baseline does not grow: ` +
        'reword the new texts and take their places out of retired-words-baseline.json.';
}

/**
 * The baseline an update run may write: today's hits, which is the file on disk without the
 * places that were reworded. Throws when a hit is not in the file, so the run cannot add a place.
 */
function shrunkBaseline(hits, listed, words) {
  const added = unlistedHits(hits, listed, words);
  if (added.length > 0) {
    throw new Error(
      'Not written: the baseline only loses places. Reword these texts instead of listing them:\n' +
        added.map(line => `  ${line}`).join('\n')
    );
  }
  return hits;
}

/** The rows of the first table under a `## heading` of a Markdown page, without the header. */
function tableUnder(markdown, heading) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === `## ${heading}`);
  if (start === -1) throw new Error(`heading "## ${heading}" not found`);
  const rows = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    if (line.trim().startsWith('|')) rows.push(line);
    else if (rows.length > 0) break;
  }
  return rows.slice(2).map(row =>
    row
      .trim()
      .replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/)
      .map(cell => cell.trim().replace(/\\\|/g, '|'))
  );
}

const LANG_LABEL = { en: 'English', de: 'German', '*': 'English and German' };
const scopeLabel = ({ scopes, area }) =>
  area ? retiredWords.areas[area].label : scopes.includes('docs') ? 'UI text and docs' : 'UI text';

const words = retiredWords.words;

describe('retired words', () => {
  let hits;
  let glossary;
  let baseline = baselineOnDisk;

  beforeAll(async () => {
    const pages = (await listDocPages(docsDir)).filter(page => page !== 'glossary.md');
    const docs = pages.map(page => [
      page,
      readFileSync(path.join(docsDir, ...page.split('/')), 'utf8')
    ]);
    hits = findHits(words, { locales: { en, de }, features: featureRegistry, docs });
    glossary = readFileSync(path.join(docsDir, 'glossary.md'), 'utf8');

    if (process.env.UPDATE_RETIRED_WORDS_BASELINE) {
      baseline = shrunkBaseline(hits, baselineOnDisk, words);
      writeFileSync(baselinePath, baselineText(baseline));
    }
  });

  test('the list is well-formed', () => {
    expect(words.length).toBeGreaterThan(0);
    const texts = { en: Object.fromEntries(leafTexts(en)), de: Object.fromEntries(leafTexts(de)) };
    const problems = [];
    for (const entry of words) {
      const name = entry.word;
      if (typeof name !== 'string' || !name.trim()) problems.push('an entry without a word');
      if (!Object.hasOwn(LANG_LABEL, entry.lang)) problems.push(`${name}: lang "${entry.lang}"`);
      if (typeof entry.use !== 'string' || !entry.use.trim()) problems.push(`${name}: no use`);
      if (
        !Array.isArray(entry.scopes) ||
        entry.scopes.length === 0 ||
        entry.scopes.some(scope => !SCOPES.includes(scope))
      ) {
        problems.push(`${name}: scopes ${JSON.stringify(entry.scopes)}`);
      }
      if (entry.area !== undefined) {
        const keys = retiredWords.areas[entry.area]?.keys ?? [];
        if (keys.length === 0) problems.push(`${name}: area "${entry.area}" has no keys`);
        // A prefix that names no text checks nothing: the texts were moved.
        for (const prefix of keys) {
          if (!Object.keys(texts.en).some(key => key.startsWith(prefix))) {
            problems.push(`${name}: no text under ${prefix}`);
          }
        }
      }
      const unknown = Object.keys(entry).filter(
        key => !['word', 'lang', 'match', 'use', 'scopes', 'allowKeys', 'area'].includes(key)
      );
      if (unknown.length > 0) problems.push(`${name}: unknown fields ${unknown.join(', ')}`);
      let expression;
      try {
        expression = matcher(entry);
      } catch (error) {
        problems.push(`${name}: match does not compile (${error.message})`);
        continue;
      }
      if (!expression.test(name)) problems.push(`${name}: match does not find the word itself`);
      // An allowed key that is gone, or no longer holds the word, allows nothing: remove it.
      for (const key of entry.allowKeys ?? []) {
        const used = langsOf(entry).some(lang => expression.test(texts[lang][key] ?? ''));
        if (!used) problems.push(`${name}: allowKeys entry ${key} does not hold the word`);
      }
    }
    const names = words.map(entry => entry.word.toLowerCase());
    problems.push(
      ...names.filter((name, i) => names.indexOf(name) !== i).map(name => `${name}: listed twice`)
    );
    expect(problems).toEqual([]);
  });

  test('are not in UI text, the feature list or the docs, apart from the baseline', () => {
    expect(unlistedHits(hits, baseline, words)).toEqual([]);
  });

  test('have a baseline that lists only places that still hold the word', () => {
    expect(staleEntries(hits, baseline)).toEqual([]);
  });

  test('have a baseline kept sorted, one entry per place, for words on the list', () => {
    const known = new Set(words.map(entry => entry.word));
    expect(Object.keys(baseline).filter(word => !known.has(word))).toEqual([]);
    for (const [word, places] of Object.entries(baseline)) {
      expect(places.length).toBeGreaterThan(0);
      expect([word, places]).toEqual([word, [...new Set(places)].sort(byCodeUnit)]);
    }
  });

  // After an update run this fails until BASELINE_SIZE is lowered to the new size.
  test('have a baseline of exactly BASELINE_SIZE places, so it cannot grow back', () => {
    expect(sizeProblem(baseline, BASELINE_SIZE)).toBeNull();
  });

  test('are the same list as "Words iHub does not use" in docs/glossary.md', () => {
    expect(tableUnder(glossary, 'Words iHub does not use')).toEqual(
      words.map(entry => [entry.word, LANG_LABEL[entry.lang], entry.use, scopeLabel(entry)])
    );
  });

  // "The glossary describes no feature an admin cannot find in the product": a term is one the
  // UI shows in both languages, and the page the row names is a route of the client. Write one
  // term per cell, and a path in backticks in the last column.
  test('glossary terms are used in the UI in both languages and name a page that exists', () => {
    const routes = appRoutes();
    // The texts as the UI shows them: `$t(product.nameShort)` reads "iHub".
    const shown = dictionary =>
      leafTexts(dictionary).map(([key, text]) => [key, resolveRefs(text, dictionary)]);
    const texts = { en: shown(en), de: shown(de) };
    const usedIn = (lang, term) => {
      const expression = new RegExp(`(?<!${LETTER})${escapeRegExp(term)}(?!${LETTER})`, 'iu');
      return texts[lang].some(([, text]) => expression.test(text));
    };
    const rows = tableUnder(glossary, 'Terms');
    expect(rows.length).toBeGreaterThanOrEqual(5);
    const problems = [];
    for (const [english, german, meaning, where] of rows) {
      if (!english || !usedIn('en', english)) problems.push(`"${english}" is in no English text`);
      if (!german || !usedIn('de', german)) problems.push(`"${german}" is in no German text`);
      if (!meaning) problems.push(`"${english}" has no meaning`);
      const pages = [...(where ?? '').matchAll(/`(\/[^`]*)`/g)].map(match => match[1]);
      if (pages.length === 0) problems.push(`"${english}" names no page`);
      for (const page of pages) {
        const route = matchRoute(page, routes);
        if (!route || route.redirectTo) problems.push(`"${english}": ${page} is not a page`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('glossary terms are not retired words', () => {
    const retired = words.map(matcher);
    const terms = tableUnder(glossary, 'Terms').flatMap(([english, german]) => [english, german]);
    expect(terms.filter(term => retired.some(expression => expression.test(term)))).toEqual([]);
  });
});

describe('the wording lint itself', () => {
  const entry = (word, extra = {}) => ({ word, lang: '*', use: 'x', scopes: ['ui'], ...extra });

  test.each(['thread', 'job', 'lease', 'steer', 'helper'])(
    'a new UI string with "%s" fails, in English and in German',
    word => {
      const locales = {
        en: { chat: { fresh: `Open the ${word} to continue` } },
        de: { chat: { fresh: `Den ${word[0].toUpperCase()}${word.slice(1)} öffnen` } }
      };
      const found = findHits(words, { locales });
      expect(found[word]).toEqual(['de:chat.fresh', 'en:chat.fresh']);
      expect(unlistedHits(found, baselineOnDisk, words)).toEqual([
        expect.stringContaining(`"${word}" in de:chat.fresh. Write instead: `),
        expect.stringContaining(`"${word}" in en:chat.fresh. Write instead: `)
      ]);
    }
  );

  test('the German words of the list fail in German text only', () => {
    const texts = {
      a: 'Ein Helfer übernimmt die Teilaufgaben',
      b: 'Der Geplante Agent und seine Workflow-Instanzen',
      c: 'Automatisierungen für alle'
    };
    const found = findHits(words, { locales: { en: texts, de: texts } });
    expect(found).toEqual({
      Helfer: ['de:a'],
      Teilaufgabe: ['de:a'],
      'Workflow-Instanz': ['de:b'],
      'Geplanter Agent': ['de:b'],
      Automatisierung: ['de:c']
    });
  });

  test('matches whole words in any case, with their plural, and across a hyphen', () => {
    const found = text => Boolean(findHits([entry('job')], { locales: { en: { key: text } } }).job);
    for (const text of ['Job', 'JOBS', 'the job.', 'job-id', '(jobs)', 'Hintergrund-Job']) {
      expect([text, found(text)]).toEqual([text, true]);
    }
    for (const text of ['jobless', 'Jobcenter', 'kojob', 'job_id', 'Aufgabe']) {
      expect([text, found(text)]).toEqual([text, false]);
    }
  });

  test('"execution" and "node" fail in workflow texts, and stay allowed elsewhere', () => {
    const locales = {
      en: {
        workflows: { a: 'Delete this execution?', b: 'Two nodes failed' },
        admin: { workflowExecutions: { c: 'Current Node' }, system: { d: 'Node.js version' } },
        chat: { e: 'Code execution' }
      },
      de: {
        workflows: {
          a: 'Workflow-Ausführungen',
          b: 'Aktueller Knotentyp',
          f: 'Workflow ausführen'
        },
        chat: { e: 'Codeausführung' }
      }
    };
    const hits = findHits(words, { locales });
    expect(hits.execution).toEqual(['en:workflows.a']);
    expect(hits.node).toEqual(['en:admin.workflowExecutions.c', 'en:workflows.b']);
    expect(hits['Ausführung']).toEqual(['de:workflows.a']);
    expect(hits.Knoten).toEqual(['de:workflows.b']);
  });

  test('does not find a word inside another, such as lease in "release"', () => {
    const locales = { en: { a: 'Release notes', b: 'A worker thread', c: 'It steered the run' } };
    expect(findHits(words, { locales })).toEqual({
      thread: ['en:b'],
      steer: ['en:c'],
      worker: ['en:b']
    });
  });

  test('skips placeholders, which are variable names', () => {
    const locales = { en: { a: '{{worker}} of {{ job.count }}', b: '{{count}} workers' } };
    expect(findHits(words, { locales })).toEqual({ worker: ['en:b'] });
  });

  test('a key on allowKeys passes, the same text under another key does not', () => {
    const job = entry('job', { allowKeys: ['people.fields.jobTitle'] });
    const locales = {
      en: { people: { fields: { jobTitle: 'Job title' } }, runs: { title: 'Job title' } }
    };
    expect(findHits([job], { locales })).toEqual({ job: ['en:runs.title'] });
  });

  test('reads name and description of every feature', () => {
    const features = [
      { id: 'a', name: { en: 'Jobs', de: 'Läufe' }, description: { en: 'Runs', de: 'Jobs' } },
      { id: 'b', name: { en: 'Runs', de: 'Läufe' }, description: { en: 'Runs', de: 'Läufe' } }
    ];
    expect(findHits([entry('job')], { features })).toEqual({
      job: ['features:a.description.de', 'features:a.name.en']
    });
  });

  test('checks docs only for words with the docs scope, and only their prose', () => {
    const page = [
      '---',
      'description: "About a sub-task."',
      '---',
      '',
      '# Page',
      '',
      'A worker runs the job.',
      '',
      '## How it **works**',
      '',
      'Each subtask reports back. See [the list](sub-task.md) and `sub-task`.',
      '',
      '```json',
      '{ "sub-task": true }',
      '```',
      '',
      '### Later',
      '',
      'Nothing here.'
    ].join('\n');
    expect(findHits(words, { docs: [['guide/page.md', page]] })).toEqual({
      'sub-task': ['docs:guide/page.md', 'docs:guide/page.md#How it works']
    });
  });

  test('skips link targets in headings, table rows and quoted lines', () => {
    const page = [
      '# See [Tasks](sub-task.md)',
      '',
      '| a | [Tasks](sub-task.md) |',
      '',
      '> See [Tasks](sub-task.md).'
    ];
    expect(findHits(words, { docs: [['p.md', page.join('\n')]] })).toEqual({});
    const text = ['# Page', '', '| a | [sub-task](x.md) |'].join('\n');
    expect(findHits(words, { docs: [['p.md', text]] })).toEqual({
      'sub-task': ['docs:p.md#Page']
    });
  });

  test('skips an HTML comment over several lines', () => {
    const page = [
      '# Page',
      '',
      'Before <!--',
      'sub-task',
      '--> after.',
      '',
      '<!--',
      '',
      'subtasks',
      '-->'
    ];
    expect(findHits(words, { docs: [['p.md', page.join('\n')]] })).toEqual({});
    const after = ['# Page', '', '<!-- a -->', 'The sub-task.'].join('\n');
    expect(findHits(words, { docs: [['p.md', after]] })).toEqual({
      'sub-task': ['docs:p.md#Page']
    });
    // After a comment closes, a `<!--` in inline code on the same line opens nothing.
    const codeAfterClose = ['# Page', '', 'Before <!--', 'comment', '--> `<!--` sub-task'].join(
      '\n'
    );
    expect(findHits(words, { docs: [['p.md', codeAfterClose]] })).toEqual({
      'sub-task': ['docs:p.md#Page']
    });
  });

  test('a fence closes only with a fence of its kind at least as long as the opener', () => {
    const page = [
      '# Page',
      '',
      '````md',
      '```',
      'sub-task',
      '```',
      '````',
      '',
      '~~~',
      '```',
      'subtask',
      '~~~'
    ];
    expect(findHits(words, { docs: [['p.md', page.join('\n')]] })).toEqual({});
  });

  test('finds a phrase across a line break of a paragraph, under its heading', () => {
    const page = [
      '# Page',
      '',
      '## Start',
      '',
      'A workflow',
      'instance starts. A workflow `x`',
      'instance in code: `workflow',
      'instance`.',
      '',
      '- A list item about a workflow',
      '  instance.'
    ].join('\n');
    expect(findHits(words, { docs: [['p.md', page]] })).toEqual({
      'workflow instance': ['docs:p.md#Start']
    });
    const apart = [
      '## A',
      '',
      'A workflow',
      '',
      'instance.',
      '',
      '- workflow',
      '- instance',
      '',
      '| workflow |',
      '| instance |'
    ];
    expect(findHits(words, { docs: [['p.md', apart.join('\n')]] })).toEqual({});
    // The lines of one quote are one paragraph; a bare `>` or a blank line ends it.
    const quoted = ['## Q', '', '> A workflow', '> instance starts.'].join('\n');
    expect(findHits(words, { docs: [['p.md', quoted]] })).toEqual({
      'workflow instance': ['docs:p.md#Q']
    });
    const quotesApart = [
      '## Q',
      '',
      '> A workflow',
      '>',
      '> instance.',
      '',
      '> workflow',
      '',
      'instance'
    ];
    expect(findHits(words, { docs: [['p.md', quotesApart.join('\n')]] })).toEqual({});
    // A line without `>` right after a quoted paragraph line continues the quote.
    const lazy = ['## Q', '', '> A workflow', 'instance starts.'].join('\n');
    expect(findHits(words, { docs: [['p.md', lazy]] })).toEqual({
      'workflow instance': ['docs:p.md#Q']
    });
  });

  test('skips an indented code block, not an indented list line or paragraph line', () => {
    const code = [
      '# Page',
      '',
      'Run this:',
      '',
      '    sub-task --now',
      '',
      '\tsubtask',
      '',
      'Done.'
    ];
    expect(findHits(words, { docs: [['p.md', code.join('\n')]] })).toEqual({});
    const prose = [
      '# Page',
      '',
      '- Item',
      '',
      '    The sub-task, a second paragraph of the item.',
      '',
      'A paragraph',
      '    with an indented sub-task line.'
    ].join('\n');
    expect(findHits(words, { docs: [['p.md', prose]] })).toEqual({
      'sub-task': ['docs:p.md#Page']
    });
  });

  test('skips link reference definitions, not the label of the link that uses one', () => {
    const page = [
      '# Page',
      '',
      'See [the list][d] and [the other list][e].',
      '',
      '[d]: sub-task.md',
      '[e]:',
      '  subtasks.md',
      '  "Sub-tasks"'
    ];
    expect(findHits(words, { docs: [['p.md', page.join('\n')]] })).toEqual({});
    const label = ['# Page', '', 'See [the sub-task][d].', '', '[d]: x.md'].join('\n');
    expect(findHits(words, { docs: [['p.md', label]] })).toEqual({
      'sub-task': ['docs:p.md#Page']
    });
  });

  test('reads emphasis as its text, and finds no phrase across inline code', () => {
    const page = (...lines) => ['## E', '', ...lines].join('\n');
    for (const text of [
      'A **workflow** instance starts.',
      'A _workflow instance_ starts.',
      'A [workflow](x.md) *instance* starts.'
    ]) {
      expect([text, findHits(words, { docs: [['p.md', page(text)]] })]).toEqual([
        text,
        { 'workflow instance': ['docs:p.md#E'] }
      ]);
    }
    expect(findHits(words, { docs: [['p.md', page('A **workflow** `x` *instance*.')]] })).toEqual(
      {}
    );
  });

  test('skips inline code of any number of backticks', () => {
    const page = ['# Page', '', 'Run ``sub-task`` and ```a `subtask` b``` now.'].join('\n');
    expect(findHits(words, { docs: [['p.md', page]] })).toEqual({});
  });

  test('reads the text of an HTML block, not its comments, tags or code', () => {
    const page = (...lines) => ['# Page', '', ...lines].join('\n');
    expect(
      findHits(words, {
        docs: [['p.md', page('<details>', '<summary>The sub-task</summary>', '</details>')]]
      })
    ).toEqual({ 'sub-task': ['docs:p.md#Page'] });
    const hidden = page(
      '<div class="sub-task">',
      '<!-- sub-task -->',
      '<pre>subtask</pre>',
      '<code>sub-task</code>',
      '</div>'
    );
    expect(findHits(words, { docs: [['p.md', hidden]] })).toEqual({});
  });

  test('reads an HTML <code> span in prose like inline code: skipped, and a barrier', () => {
    const page = (...lines) => ['## H', '', ...lines].join('\n');
    expect(findHits(words, { docs: [['p.md', page('Run <code>sub-task</code> now.')]] })).toEqual(
      {}
    );
    expect(
      findHits(words, { docs: [['p.md', page('A workflow <code></code> instance.')]] })
    ).toEqual({});
    expect(
      findHits(words, { docs: [['p.md', page('Run <code>x</code>, the sub-task.')]] })
    ).toEqual({ 'sub-task': ['docs:p.md#H'] });
  });

  test('reads inline HTML tags in prose as the viewer shows them: no space for inline markup', () => {
    const page = text => ['## H', '', text].join('\n');
    const found = text => findHits(words, { docs: [['p.md', page(text)]] });
    for (const text of [
      'A sub<span>-task</span> here.',
      'A <b>sub</b>task here.',
      'A <em>sub</em><strong>-task</strong>.',
      'A <a href="x.md">sub</a><i>task</i>.'
    ]) {
      expect([text, found(text)]).toEqual([text, { 'sub-task': ['docs:p.md#H'] }]);
    }
    for (const text of ['A sub<br>task.', 'A sub<br/>-task.', 'A sub<div>task</div>.']) {
      expect([text, found(text)]).toEqual([text, {}]);
    }
  });

  test('reads an HTML comment in prose as the viewer shows it: nothing', () => {
    const page = (...lines) => ['# Page', '', ...lines].join('\n');
    for (const text of ['A sub<!-- x -->-task.', '<p>A sub<!-- x -->-task</p>']) {
      expect([text, findHits(words, { docs: [['p.md', page(text)]] })]).toEqual([
        text,
        { 'sub-task': ['docs:p.md#Page'] }
      ]);
    }
  });

  test('reads tags of an HTML block whose quoted attributes hold ">"', () => {
    const page = (...lines) => ['# Page', '', ...lines].join('\n');
    for (const html of [
      '<div data-note="x > sub-task">Ready</div>',
      "<div data-note='x > sub-task'>Ready</div>"
    ]) {
      expect([html, findHits(words, { docs: [['p.md', page(html)]] })]).toEqual([html, {}]);
    }
    expect(
      findHits(words, { docs: [['p.md', page('<div title="a > b">The sub-task</div>')]] })
    ).toEqual({ 'sub-task': ['docs:p.md#Page'] });
  });

  test('decodes character references in prose, without reading the result as markup', () => {
    const page = (...lines) => ['# Page', '', ...lines].join('\n');
    expect(
      findHits(words, { docs: [['p.md', page('A sub&#45;task and a workflow&nbsp;instance.')]] })
    ).toEqual({ 'sub-task': ['docs:p.md#Page'], 'workflow instance': ['docs:p.md#Page'] });
    expect(
      findHits(words, {
        docs: [['p.md', page('<p>The sub&#x2D;task, a workflow&#160;instance</p>')]]
      })
    ).toEqual({ 'sub-task': ['docs:p.md#Page'], 'workflow instance': ['docs:p.md#Page'] });
    expect(
      findHits(words, { docs: [['p.md', page('<p>&lt;code&gt;sub-task&lt;/code&gt;</p>')]] })
    ).toEqual({ 'sub-task': ['docs:p.md#Page'] });
    expect(findHits(words, { docs: [['p.md', page('A sub\\&#45;task.')]] })).toEqual({});
  });

  test('reads each paragraph of an HTML block apart, and a paragraph as a whole', () => {
    const page = (...lines) => ['# Page', '', ...lines].join('\n');
    const apart = page('<div>', '<p>A workflow</p>', '<p>instance.</p>', '</div>');
    expect(findHits(words, { docs: [['p.md', apart]] })).toEqual({});
    const listed = page('<ul><li>A workflow</li><li>instance</li></ul>');
    expect(findHits(words, { docs: [['p.md', listed]] })).toEqual({});
    const whole = page('<div>', '<p>A <b>workflow</b>', 'instance starts.</p>', '</div>');
    expect(findHits(words, { docs: [['p.md', whole]] })).toEqual({
      'workflow instance': ['docs:p.md#Page']
    });
  });

  test('skips a fenced code block inside a quote or a list item', () => {
    const page = [
      '# Page',
      '',
      '> ~~~',
      '> sub-task',
      '> ~~~',
      '',
      '- Item',
      '',
      '  ```',
      '  subtask',
      '  ```'
    ];
    expect(findHits(words, { docs: [['p.md', page.join('\n')]] })).toEqual({});
    const after = ['# Page', '', '> ~~~', '> code', '> ~~~', '>', '> A sub-task.'].join('\n');
    expect(findHits(words, { docs: [['p.md', after]] })).toEqual({
      'sub-task': ['docs:p.md#Page']
    });
  });

  test('a listed place passes, a new place for the same word fails, a fixed place is stale', () => {
    const listed = { lease: ['en:abortCauses.lease_lost'] };
    const lease = [entry('lease', { use: 'plain words' })];
    const today = { lease: ['en:abortCauses.lease_lost'] };
    expect(unlistedHits(today, listed, lease)).toEqual([]);
    expect(staleEntries(today, listed)).toEqual([]);

    const grown = { lease: ['en:abortCauses.lease_lost', 'en:runs.takenOver'] };
    expect(unlistedHits(grown, listed, lease)).toEqual([
      '"lease" in en:runs.takenOver. Write instead: plain words'
    ]);

    expect(staleEntries({}, listed)).toEqual([
      'lease: remove en:abortCauses.lease_lost from retired-words-baseline.json'
    ]);
  });

  test('the size of the baseline is pinned: a shrink lowers the number, growth fails', () => {
    const listed = { lease: ['en:a', 'en:b'], job: ['de:c'] };
    expect(sizeProblem(listed, 3)).toBeNull();
    expect(sizeProblem({}, 0)).toBeNull();
    // One place was reworded and removed: the number has to follow, or it would be slack.
    expect(sizeProblem({ lease: ['en:a'], job: ['de:c'] }, 3)).toBe(
      'The baseline lists 2 places, BASELINE_SIZE is 3. Lower BASELINE_SIZE to 2.'
    );
    expect(sizeProblem({ ...listed, job: ['de:c', 'en:runs.title'] }, 3)).toMatch(
      /^The baseline lists 4 places, BASELINE_SIZE is 3\. The baseline does not grow/
    );
  });

  test('an update run only removes places from the baseline', () => {
    const lease = [entry('lease', { use: 'plain words' }), entry('job', { use: 'run' })];
    const listed = { lease: ['en:abortCauses.lease_lost', 'en:runs.takenOver'], job: ['en:a'] };

    // Nothing changed, one place reworded, a whole word reworded: the rest is written.
    expect(shrunkBaseline(listed, listed, lease)).toEqual(listed);
    const reworded = { lease: ['en:abortCauses.lease_lost'], job: ['en:a'] };
    expect(shrunkBaseline(reworded, listed, lease)).toEqual(reworded);
    expect(shrunkBaseline({ job: ['en:a'] }, listed, lease)).toEqual({ job: ['en:a'] });
    expect(shrunkBaseline({}, listed, lease)).toEqual({});

    // A new place is refused, also when a reworded one makes room for it under the old size.
    const traded = { lease: ['en:abortCauses.lease_lost'], job: ['en:a', 'en:runs.title'] };
    expect(placeCount(traded)).toBe(placeCount(listed));
    expect(() => shrunkBaseline(traded, listed, lease)).toThrow(
      'Not written: the baseline only loses places. Reword these texts instead of listing them:\n' +
        '  "job" in en:runs.title. Write instead: run'
    );
    // A word the file does not list at all.
    expect(() => shrunkBaseline({ job: ['en:a'] }, { lease: ['en:b'] }, lease)).toThrow(
      '"job" in en:a. Write instead: run'
    );
  });

  test('reads a glossary table, also with an escaped pipe in a cell', () => {
    const markdown = [
      '## Words',
      '',
      'Intro.',
      '',
      '| Word | Use |',
      '| ---- | --- |',
      '| job | run \\| Lauf |',
      '| lease |  |',
      '',
      'After.',
      '',
      '| not | this |'
    ].join('\n');
    expect(tableUnder(markdown, 'Words')).toEqual([
      ['job', 'run | Lauf'],
      ['lease', '']
    ]);
    expect(() => tableUnder(markdown, 'Missing')).toThrow('heading "## Missing" not found');
  });
});
