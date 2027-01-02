// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Section retrieval for text sources exposed as tools.
 *
 * A source tool used to return the whole source on every call. That breaks
 * as soon as the content is larger than one tool result may be: the agent
 * loop replaces a result above `policies.context.spillThresholdBytes` (64 KB)
 * with a 16 KB preview, so for the ~2 MB iHub Documentation the model only
 * ever saw the book's front matter. The whole document (~500K tokens) would
 * not fit most context windows anyway.
 *
 * Content that fits {@link RESULT_BUDGET_CHARS} is still returned whole.
 * Larger content is split into sections at its Markdown headings, and the
 * tool returns what the model asks for: the sections that best match `query`
 * (BM25 keyword ranking, with German word forms and compounds, see
 * `germanTerms.js`), one `section` by id, or, with neither, an outline
 * to choose from.
 *
 * @module sources/documentRetrieval
 */
import crypto from 'node:crypto';
import { estimateTokens } from '../../shared/tokenEstimator.js';
import { GermanVocabulary, languageMark } from './germanTerms.js';

/**
 * Most characters one tool result carries. Stays below the loop's 64 KB spill
 * threshold with room for JSON escaping, multi-byte characters and metadata.
 */
export const RESULT_BUDGET_CHARS = 40000;

/** Roughly the tokens a result of {@link RESULT_BUDGET_CHARS} holds (chars / 4). */
export const RESULT_BUDGET_TOKENS = Math.round(RESULT_BUDGET_CHARS / 4);

/** Sections longer than this are searched (and paged) in parts. */
const MAX_PART_CHARS = 6000;
/** Most hits one search result returns. */
const MAX_SEARCH_RESULTS = 8;
/** A hit shorter than this also brings its subsections (up to one part's size). */
const EXPAND_BELOW_CHARS = 1500;
/** Parts scoring below this share of the best match are left out. */
const MIN_RELATIVE_SCORE = 0.2;
/** Headings deeper than this stay inside their parent section. */
const MAX_SECTION_LEVEL = 4;
/** Most further section ids a section read names when it continues. */
const MAX_CONTINUATIONS = 20;

// BM25 parameters, and the extra weight a term carries in a section's own
// heading and in its parents' headings.
const K1 = 1.2;
const B = 0.75;
const TITLE_WEIGHT = 3;
const PATH_WEIGHT = 1;
/** Weight of a document term that only starts with the query term. */
const PREFIX_WEIGHT = 0.5;
const MAX_PREFIX_EXPANSIONS = 30;
// Weight of the German relatives of a query word, next to 1 for the word itself: the same
// word in another form (Haus – Häuser), a compound that ends with it (Steuer – Umsatzsteuer),
// one that has it elsewhere (Steuerberater), one whose first part the texts do not know, and
// a part of a queried compound (Umsatzsteuer – Steuer). Set by hand and checked on the
// GermanQuAD training questions, where the compound weights hardly matter between 0.25 and 0.8.
const FORM_WEIGHT = 0.9;
const COMPOUND_HEAD_WEIGHT = 0.5;
const COMPOUND_MODIFIER_WEIGHT = 0.4;
const COMPOUND_OPEN_WEIGHT = 0.3;
const COMPOUND_PART_WEIGHT = 0.4;
/** How much of a document says which language its parts without function words are in. */
const LANGUAGE_SAMPLE_CHARS = 20000;

const INDEX_CACHE_SIZE = 4;
/**
 * Most characters the cached document indexes may stand for together. A
 * 10 MB text takes about 130 MB of heap with its index (German prose has more different
 * words and takes more), so the cache is held to a weight as well as a count.
 */
const INDEX_CACHE_MAX_CHARS = 30_000_000;
const STATS_CACHE_SIZE = 64;

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
// Written by scripts/export-docs-markdown.js before each consolidated file.
const SOURCE_MARKER_RE = /^<!--\s*Source:\s*(.+?)\s*-->\s*$/;
const WORD_RE = /[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*/gu;
const CAMEL_SPLIT_RE = /(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u;
const LETTERS_ONLY_RE = /^\p{L}+$/u;
const PART_SUFFIX_RE = /^(.*)#(\d+)$/;

// English and German function words; they match nearly every section.
const STOPWORDS = new Set(
  (
    'a an and are as at be by can could do does for from has have how i if in into is it its ' +
    'me my no not of on or our should so than that the their them then there these they this ' +
    'those to was we were what when where which who why will with would you your ' +
    'am auch auf aus bei bin da das dass dem den der des die ein eine einem einen einer es ' +
    'für gibt hat ich im ist kann kein keine man mein meine mit nicht noch nur oder sich ' +
    'sie sind so um und uns von was welche welcher welches wenn wie wir wird zu zum zur über'
  ).split(' ')
);

// Stripped once, longest first, so inflected forms share a term
// ("configure", "configured", "configuration" → "configur").
const SUFFIXES = [
  'ations',
  'ation',
  'ungen',
  'ings',
  'ing',
  'ies',
  'ied',
  'ung',
  'ers',
  'ed',
  'es',
  'er',
  'en',
  'e'
];

function stem(term) {
  if (!LETTERS_ONLY_RE.test(term)) return term;
  for (const suffix of SUFFIXES) {
    if (term.length - suffix.length >= 4 && term.endsWith(suffix)) {
      return suffix === 'ies' || suffix === 'ied'
        ? `${term.slice(0, -3)}y`
        : term.slice(0, -suffix.length);
    }
  }
  if (term.length >= 4 && term.endsWith('s') && !term.endsWith('ss')) return term.slice(0, -1);
  return term;
}

/**
 * Split text into search terms: lower-cased, stemmed, without stop words.
 * Compound words keep their whole form next to their parts, so `exposeAs`,
 * `ihub-documentation` and `5.5.11` match both as written and piece by piece.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  return readWords(text).words.map(word => word.term);
}

/**
 * What the search knows about one word: its index term (null for a stop word), its
 * {@link languageMark}, and whether it is in the German vocabulary of the index yet.
 */
function describeWord(lower) {
  const isIndexed = lower.length >= 2 && !STOPWORDS.has(lower);
  return {
    lower,
    term: isIndexed ? stem(lower) : null,
    mark: languageMark(lower),
    // Set while an index is built.
    isGerman: false,
    entry: null
  };
}

/** Words already read: `written` as in the text, `lower` the description of each word. */
const newWordCache = () => ({ written: new Map(), lower: new Map() });

/** The described words one written word stands for: itself, and its pieces if it has any. */
function describeWritten(written, known) {
  const found = [];
  const push = raw => {
    const lower = raw.toLowerCase();
    let word = known.lower.get(lower);
    if (!word) known.lower.set(lower, (word = describeWord(lower)));
    found.push(word);
  };
  const parts = written.split(/[._-]/);
  if (parts.length > 1) push(written);
  for (const part of parts) {
    const pieces = part.split(CAMEL_SPLIT_RE);
    if (pieces.length > 1) push(part);
    for (const piece of pieces) push(piece);
  }
  return found;
}

/**
 * The words behind {@link tokenize}, and which language they speak.
 * @param {string} text
 * @param {ReturnType<typeof newWordCache>} [known] - Words read before; a text repeats
 *   most of its words, so an index build passes one cache for all of them
 * @returns {{words: Array<{lower: string, term: string}>, language: number}} `language`
 *   above zero reads as German, below as English, zero as neither
 */
function readWords(text, known = newWordCache()) {
  const words = [];
  let language = 0;
  // NFC: a decomposed "ä" (common in text from PDF files) would end the word.
  for (const written of String(text ?? '')
    .normalize('NFC')
    .match(WORD_RE) ?? []) {
    let described = known.written.get(written);
    if (!described) known.written.set(written, (described = describeWritten(written, known)));
    for (const word of described) {
      language += word.mark;
      if (word.term !== null) words.push(word);
    }
  }
  return { words, language };
}

/**
 * URL-style id for a heading ("Sources System" → "sources-system").
 * @param {string} text
 * @returns {string}
 */
export function slugify(text) {
  const slug = String(text ?? '')
    .normalize('NFKD')
    .replaceAll(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return slug || 'section';
}

// Titles keep any `<…>` they contain (`<content>` blocks, `<appId>`): they
// are escaped wherever they are written out, never rendered as HTML.
function cleanHeading(raw) {
  return raw
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/[*`]/g, '')
    .trim();
}

/**
 * Split Markdown into sections at its headings (levels 1–4). Headings inside
 * fenced code blocks (`# comment` lines in shell snippets) are not headings.
 *
 * @param {string} content
 * @returns {Array<{id: string, title: string, level: number, path: string[],
 *   file: string|null, text: string}>} Sections in document order; `path`
 *   holds the titles of the enclosing sections, `file` the consolidated
 *   source file named by the last `<!-- Source: … -->` marker.
 */
export function splitSections(content) {
  const lines = String(content ?? '').split(/\r?\n/);
  const sections = [];
  const idCounts = new Map();
  const stack = [];
  let fence = null;
  let file = null;
  let current = { title: '', level: 0, path: [], file: null, lines: [] };

  const flush = () => {
    const text = current.lines.join('\n').trim();
    if (!text) return;
    const title = current.title || 'Introduction';
    const base = slugify(title);
    const count = (idCounts.get(base) || 0) + 1;
    idCounts.set(base, count);
    sections.push({
      id: count === 1 ? base : `${base}-${count}`,
      title,
      level: current.level,
      path: current.path,
      file: current.file,
      text
    });
  };

  for (const line of lines) {
    if (fence) {
      const close = FENCE_CLOSE_RE.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      current.lines.push(line);
      continue;
    }
    const open = FENCE_OPEN_RE.exec(line);
    if (open) {
      fence = open[1];
      current.lines.push(line);
      continue;
    }
    const marker = SOURCE_MARKER_RE.exec(line);
    if (marker) {
      file = marker[1];
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading && heading[1].length <= MAX_SECTION_LEVEL) {
      flush();
      const level = heading[1].length;
      const title = cleanHeading(heading[2]) || 'Untitled';
      while (stack.length && stack.at(-1).level >= level) stack.pop();
      current = { title, level, path: stack.map(s => s.title), file, lines: [line] };
      stack.push({ level, title });
      continue;
    }
    current.lines.push(line);
  }
  flush();
  return sections;
}

/** Split text into blocks at blank lines, keeping fenced code blocks whole. */
function splitBlocks(text) {
  const blocks = [];
  let block = [];
  let fence = null;
  for (const line of text.split('\n')) {
    if (fence) {
      const close = FENCE_CLOSE_RE.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
    } else {
      const open = FENCE_OPEN_RE.exec(line);
      if (open) fence = open[1];
      else if (!line.trim()) {
        if (block.length) blocks.push(block.join('\n'));
        block = [];
        continue;
      }
    }
    block.push(line);
  }
  if (block.length) blocks.push(block.join('\n'));
  return blocks;
}

/** Split a block that is longer than `maxChars` at line ends. */
function splitLongBlock(block, maxChars) {
  const pieces = [];
  let piece = '';
  for (const line of block.split('\n')) {
    if (line.length > maxChars) {
      if (piece) pieces.push(piece);
      piece = '';
      for (let i = 0; i < line.length; i += maxChars) pieces.push(line.slice(i, i + maxChars));
      continue;
    }
    if (piece && piece.length + line.length + 1 > maxChars) {
      pieces.push(piece);
      piece = '';
    }
    piece = piece ? `${piece}\n${line}` : line;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

/**
 * Split one section's text into parts of at most `maxChars`, at paragraph
 * boundaries where possible.
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {string[]}
 */
export function splitIntoParts(text, maxChars = MAX_PART_CHARS) {
  if (text.length <= maxChars) return [text];
  const parts = [];
  let part = '';
  for (const block of splitBlocks(text)) {
    const pieces = block.length > maxChars ? splitLongBlock(block, maxChars) : [block];
    for (const piece of pieces) {
      if (part && part.length + piece.length + 2 > maxChars) {
        parts.push(part);
        part = '';
      }
      part = part ? `${part}\n\n${piece}` : piece;
    }
  }
  if (part) parts.push(part);
  return parts;
}

function hashContent(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/** Small insertion-ordered LRU on a Map. */
function cacheGet(cache, key) {
  if (!cache.has(key)) return undefined;
  const value = cache.get(key);
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function cacheSet(cache, key, value, maxSize, { maxWeight = Infinity } = {}) {
  cache.set(key, value);
  if (cache.size > maxSize) cache.delete(cache.keys().next().value);
  // Held to a weight too: drop the oldest until the characters indexed fit,
  // never the entry just added (one text may be over the weight on its own).
  let weight = 0;
  for (const entry of cache.values()) weight += entry?.characters || 0;
  for (const oldest of [...cache.keys()]) {
    if (weight <= maxWeight || cache.size <= 1) break;
    weight -= cache.get(oldest)?.characters || 0;
    cache.delete(oldest);
  }
}

const statsCache = new Map();

/**
 * Size of a piece of source content, cached by content hash (tokenizing a
 * 2 MB document takes a few hundred milliseconds).
 * @param {string} content
 * @returns {{tokens: number, characters: number}}
 */
export function getContentStats(content) {
  const text = typeof content === 'string' ? content : '';
  const key = hashContent(text);
  const cached = cacheGet(statsCache, key);
  if (cached) return cached;
  const stats = { tokens: estimateTokens(text), characters: text.length };
  cacheSet(statsCache, key, stats, STATS_CACHE_SIZE);
  return stats;
}

const indexCache = new Map();

/**
 * Sections, searchable parts and an inverted index over one or more
 * documents. Each part remembers the document it came from (`docId`), so a
 * project of many items is one corpus the search ranks together.
 *
 * @param {Array<{id: string|null, text: string, name?: string}>} docs
 * @returns {{sections: Array, parts: Array, postings: Map, avgLength: number,
 *   docs: Array<{id: string|null, name: string, sections: number, chars: number}>,
 *   tokens: number, characters: number}}
 */
function indexDocuments(docs) {
  const sections = [];
  const parts = [];
  const postings = new Map();
  const summary = [];
  let totalLength = 0;
  let characters = 0;
  let tokens = 0;
  const known = newWordCache();
  const german = new GermanVocabulary();
  // One entry per term, with its count in the part being read: a text of millions of
  // words then looks a word up once, in `known`, not once per map.
  const entries = new Map();
  const entryOf = term => {
    let entry = entries.get(term);
    if (!entry) {
      entry = { list: [], partIndex: -1, weight: 0 };
      entries.set(term, entry);
      postings.set(term, entry.list);
    }
    return entry;
  };

  for (const doc of docs) {
    const text = typeof doc?.text === 'string' ? doc.text : '';
    const docId = doc?.id ?? null;
    const docSections = splitSections(text);
    const stats = getContentStats(text);
    characters += stats.characters;
    tokens += stats.tokens;
    summary.push({
      id: docId,
      name: String(doc?.name || docId || ''),
      sections: docSections.length,
      chars: stats.characters,
      tokens: stats.tokens
    });
    // For a part without a function word of either language: a table, a list, code.
    const docLanguage = readWords(text.slice(0, LANGUAGE_SAMPLE_CHARS), known).language;
    for (const section of docSections) {
      const sectionIndex = sections.length;
      sections.push({ ...section, docId });
      const texts = splitIntoParts(section.text);
      const titleWords = readWords(section.title, known).words;
      const pathWords = readWords(section.path.join(' '), known).words;
      texts.forEach((partText, i) => {
        const { words: bodyWords, language } = readWords(partText, known);
        const isGerman = (language || docLanguage) >= 0;
        const partIndex = parts.length;
        const length = bodyWords.length + titleWords.length;
        totalLength += length;
        parts.push({
          sectionIndex,
          docId,
          part: i + 1,
          partCount: texts.length,
          text: partText,
          length,
          isGerman
        });

        const found = [];
        const add = (word, weight) => {
          if (isGerman && !word.isGerman) {
            word.isGerman = true;
            german.add(word.lower, word.term);
          }
          const entry = (word.entry ??= entryOf(word.term));
          if (entry.partIndex !== partIndex) {
            entry.partIndex = partIndex;
            entry.weight = 0;
            found.push(entry);
          }
          entry.weight += weight;
        };
        for (const word of bodyWords) add(word, 1);
        for (const word of titleWords) add(word, TITLE_WEIGHT);
        for (const word of pathWords) add(word, PATH_WEIGHT);
        for (const { list, weight } of found) list.push(partIndex, weight);
      });
    }
  }

  return {
    sections,
    parts,
    postings,
    german: german.finish(),
    avgLength: parts.length ? totalLength / parts.length : 0,
    docs: summary,
    tokens,
    characters
  };
}

/**
 * Sections, searchable parts and an inverted index for `content`, cached by
 * content hash so a document is indexed once, not on every tool call.
 * @param {string} content
 */
export function getDocumentIndex(content) {
  const key = hashContent(content);
  const cached = cacheGet(indexCache, key);
  if (cached) return cached;
  const index = indexDocuments([{ id: null, text: content }]);
  cacheSet(indexCache, key, index, INDEX_CACHE_SIZE, { maxWeight: INDEX_CACHE_MAX_CHARS });
  return index;
}

/**
 * One index over several documents — a project's items as one corpus. Not
 * cached here: the caller knows when its documents change and keys its own
 * cache by that (the local knowledge provider does).
 *
 * @param {Array<{id: string, text: string, name?: string}>} docs
 * @returns {ReturnType<typeof indexDocuments>}
 */
export function buildCorpusIndex(docs) {
  return indexDocuments(Array.isArray(docs) ? docs : []);
}

/** The query term itself plus the indexed terms it is a prefix of. */
function expandTerm(index, term) {
  const expansions = [];
  if (index.postings.has(term)) expansions.push([term, 1]);
  if (term.length < 4) return expansions;
  const prefixed = [];
  for (const [candidate, list] of index.postings) {
    if (candidate !== term && candidate.startsWith(term)) prefixed.push([candidate, list.length]);
  }
  prefixed
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_PREFIX_EXPANSIONS)
    .forEach(([candidate]) => expansions.push([candidate, PREFIX_WEIGHT]));
  return expansions;
}

/**
 * Whether a word of a query is to find its German relatives. A query of a few keywords
 * does not tell its language, so the texts do: "Server" stays an English word in English
 * documentation that quotes a German sentence or two.
 * @param {ReturnType<typeof indexDocuments>} index
 * @param {{term: string}} word
 * @param {number} language - Of the query, see {@link readWords}
 */
function isGermanWord(index, { term }, language) {
  // English parts add nothing to the vocabulary, so a search of English texts is as before.
  if (language < 0 || !index.german.size) return false;
  const list = index.postings.get(term);
  if (language > 0 || !list) return true;
  let german = 0;
  for (let i = 0; i < list.length; i += 2) if (index.parts[list[i]].isGerman) german += 1;
  return german >= list.length / 4;
}

/**
 * What else a German query word finds: its other forms, compounds with it, its own parts
 * when it is a compound, and what it is a prefix of. Each term with its best weight.
 * @returns {Array<[string, number]>}
 */
function expandGermanWord(index, { lower, term }) {
  const { german } = index;
  const weights = new Map();
  const add = (terms, weight) => {
    for (const found of terms) {
      if (found !== term && !(weights.get(found) >= weight)) weights.set(found, weight);
    }
  };
  add(german.forms(lower), FORM_WEIGHT);
  const { heads, modifiers, open } = german.compounds(lower);
  add(heads, COMPOUND_HEAD_WEIGHT);
  add(modifiers, COMPOUND_MODIFIER_WEIGHT);
  add(open, COMPOUND_OPEN_WEIGHT);
  for (const part of german.split(lower)) add(german.forms(part), COMPOUND_PART_WEIGHT);
  add(
    expandTerm(index, term).map(([found]) => found),
    PREFIX_WEIGHT
  );
  return [...weights];
}

/**
 * Rank the document's parts for `query` with BM25; parts that match more of
 * the query's terms get up to twice their score. A German query also finds other
 * forms of its words and compounds with them (`germanTerms.js`), below the words as asked.
 * @returns {Array<{partIndex: number, score: number}>} best first
 */
export function searchDocument(index, query) {
  const { words, language } = readWords(query);
  const queryWords = [...new Map(words.map(word => [word.term, word])).values()];
  if (!queryWords.length || !index.parts.length) return [];

  const count = index.parts.length;
  const scores = new Float64Array(count);
  const matchedTerms = new Uint16Array(count);

  const idfOf = docTerm => {
    const df = index.postings.get(docTerm).length / 2;
    return Math.log(1 + (count - df + 0.5) / (df + 0.5));
  };
  /** Call `visit(partIndex, score)` for each part that holds `docTerm`. */
  const scoreTerm = (docTerm, weight, idf, visit) => {
    const list = index.postings.get(docTerm);
    for (let i = 0; i < list.length; i += 2) {
      const partIndex = list[i];
      const tf = list[i + 1];
      const norm = 1 - B + (B * index.parts[partIndex].length) / (index.avgLength || 1);
      visit(partIndex, (weight * idf * tf * (K1 + 1)) / (tf + K1 * norm));
    }
  };

  for (const word of queryWords) {
    const hit = new Set();
    const addScore = (partIndex, score) => {
      scores[partIndex] += score;
      hit.add(partIndex);
    };
    if (isGermanWord(index, word, language)) {
      const isKnown = index.postings.has(word.term);
      const ownIdf = isKnown ? idfOf(word.term) : Infinity;
      if (isKnown) scoreTerm(word.term, 1, ownIdf, addScore);
      // A rare compound must not outrank the word itself, nor many of them add up to
      // more: no relative counts as rarer than the word, and only a part's best one counts.
      const best = new Map();
      for (const [docTerm, weight] of expandGermanWord(index, word)) {
        scoreTerm(docTerm, weight, Math.min(idfOf(docTerm), ownIdf), (partIndex, score) => {
          if (!(best.get(partIndex) >= score)) best.set(partIndex, score);
        });
      }
      for (const [partIndex, score] of best) addScore(partIndex, score);
    } else {
      for (const [docTerm, weight] of expandTerm(index, word.term)) {
        scoreTerm(docTerm, weight, idfOf(docTerm), addScore);
      }
    }
    for (const partIndex of hit) matchedTerms[partIndex]++;
  }

  const results = [];
  for (let i = 0; i < count; i++) {
    if (scores[i] > 0) {
      results.push({ partIndex: i, score: scores[i] * (1 + matchedTerms[i] / queryWords.length) });
    }
  }
  return results.sort((a, b) => b.score - a.score || a.partIndex - b.partIndex);
}

/**
 * Rank a corpus for `query`, optionally within some documents only.
 *
 * @param {ReturnType<typeof buildCorpusIndex>} index
 * @param {string} query
 * @param {{docIds?: Iterable<string>}} [options]
 * @returns {Array<{partIndex: number, docId: string|null, score: number}>} best first
 */
export function searchCorpus(index, query, { docIds } = {}) {
  const allowed = docIds ? new Set(docIds) : null;
  return searchDocument(index, query)
    .filter(hit => !allowed || allowed.has(index.parts[hit.partIndex].docId))
    .map(hit => ({ ...hit, docId: index.parts[hit.partIndex].docId }));
}

/**
 * The best passages of a corpus for `query`, as structured hits rather than
 * rendered XML: the knowledge tools report them to the model and to the
 * sources panel alike. A short hit (mostly a heading) brings its subsections
 * along, as the source tools do.
 *
 * @param {ReturnType<typeof buildCorpusIndex>} index
 * @param {string} query
 * @param {{limit?: number, budgetChars?: number, docIds?: Iterable<string>}} [options]
 * @returns {Array<{partIndex: number, docId: string|null, sectionId: string, title: string,
 *   path: string[], part: number, partCount: number, text: string, score: number,
 *   chars: number}>}
 */
export function collectHits(
  index,
  query,
  {
    limit = MAX_SEARCH_RESULTS,
    budgetChars = RESULT_BUDGET_CHARS,
    docIds,
    minRelativeScore = MIN_RELATIVE_SCORE
  } = {}
) {
  const ranked = searchCorpus(index, query, { docIds });
  if (!ranked.length) return [];
  const best = ranked[0].score;
  const included = new Set();
  const hits = [];
  let used = 0;
  for (const { partIndex, score } of ranked) {
    if (hits.length >= limit || score < best * minRelativeScore) break;
    if (included.has(partIndex)) continue;
    const hit = index.parts[partIndex];
    const section = index.sections[hit.sectionIndex];
    const members = [partIndex];
    if (hit.partCount === 1 && hit.text.length < EXPAND_BELOW_CHARS) {
      let chars = hit.text.length;
      const end = subtreeEnd(index, partIndex);
      for (let i = partIndex + 1; i < end; i++) {
        if (included.has(i)) continue;
        if (chars + index.parts[i].text.length > MAX_PART_CHARS) break;
        members.push(i);
        chars += index.parts[i].text.length;
      }
    }
    const text = members.map(i => index.parts[i].text).join('\n\n');
    if (used + text.length > budgetChars) continue;
    members.forEach(i => included.add(i));
    used += text.length;
    hits.push({
      partIndex,
      docId: hit.docId ?? null,
      sectionId: partId(section, hit.part, hit.partCount),
      title: section.title,
      path: [...section.path, section.title],
      part: hit.part,
      partCount: hit.partCount,
      text,
      score,
      chars: text.length
    });
  }
  return hits;
}

// Passage selection ({@link collectPassages}). The values come from GermanQuAD's training
// split and MultiDoc2Dial's training dialogues, not from a held-out test set.
/** Target length of a passage: about 250–300 tokens. */
const PASSAGE_CHARS = 1200;
/** Parts whose passages are compared; the rest rank too low to matter. */
const PASSAGE_PARTS = 30;
/** Weight of a passage's own match next to the match of the part it stands in. */
const PASSAGE_WEIGHT = 2;
const PASSAGE_K1 = 2;
const PASSAGE_PREFIX_WEIGHT = 0.3;
const PASSAGE_COMPOUND_WEIGHT = 0.5;
/** Terms a passage of {@link PASSAGE_CHARS} holds on average, for the length norm. */
const PASSAGE_TERMS = PASSAGE_CHARS / 7;
/** Weight of the user's previous question, and how it falls for each one before it. */
const CONTEXT_WEIGHT = 0.3;
const CONTEXT_DECAY = 0.7;
const MIN_COMPOUND_CHARS = 9;
const MIN_COMPOUND_HALF = 4;

/**
 * Most passages of table rows from one document. Rows repeat each other: a lookup
 * finds its row among the best few, and a question about many rows is not
 * answered by some of them.
 */
const MAX_TABLE_PASSAGES = 6;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/;

/** Whether a passage is mostly rows of a table. */
function isTableRows(text) {
  const lines = text.split('\n').filter(line => line.trim());
  return lines.filter(line => TABLE_ROW.test(line)).length > lines.length / 2;
}

/**
 * The column names of a table that began before a passage: the row above the
 * nearest `|---|` line in the text before it. '' when the passage has them itself.
 */
function tableHeaderOf(index, partIndex, passage) {
  const [first, second = ''] = passage.split('\n', 2);
  if (!TABLE_ROW.test(first) || TABLE_RULE.test(second)) return '';
  const { sectionIndex, text } = index.parts[partIndex];
  const before = text.slice(0, Math.max(0, text.indexOf(passage)));
  for (let at = partIndex; index.parts[at]?.sectionIndex === sectionIndex; at--) {
    const lines = (at === partIndex ? before : index.parts[at].text).split('\n');
    const rule = lines.findLastIndex(line => TABLE_RULE.test(line));
    if (rule > 0) return `${lines[rule - 1]}\n${lines[rule]}`;
  }
  return '';
}

/** The indexed terms in order, so the terms with a prefix are one range. */
function vocabularyOf(index) {
  index.vocabulary ??= [...index.postings.keys()].sort();
  return index.vocabulary;
}

/** Where the terms that are not smaller than `term` start. */
function lowerBound(vocabulary, term) {
  let low = 0;
  let high = vocabulary.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (vocabulary[middle] < term) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The two indexed words a compound is made of ("Personenbahnhof" → "person", "bahnhof"), or none. */
function compoundHalves(index, term) {
  if (term.length < MIN_COMPOUND_CHARS || !LETTERS_ONLY_RE.test(term)) return [];
  for (let at = term.length - MIN_COMPOUND_HALF; at >= MIN_COMPOUND_HALF; at--) {
    const tail = term.slice(at);
    if (!index.postings.has(tail)) continue;
    const head = term.slice(0, at);
    // German joins with "s", "n", "en" or "e" ("Leistungs-träger").
    const bare = head.replace(/(?:s|en|n|e)$/, '');
    if (index.postings.has(head)) return [head, tail];
    if (bare.length >= MIN_COMPOUND_HALF && index.postings.has(bare)) return [bare, tail];
  }
  return [];
}

/** The indexed terms a query term stands for, with their weight and rarity. */
function passageTerms(index, term) {
  const found = [];
  const add = (docTerm, weight) => {
    const list = index.postings.get(docTerm);
    const df = list.length / 2;
    const idf = Math.log(1 + (index.parts.length - df + 0.5) / (df + 0.5));
    found.push({ docTerm, list, weight: weight * idf });
  };
  if (index.postings.has(term)) add(term, 1);
  if (term.length >= 4) {
    const vocabulary = vocabularyOf(index);
    const prefixed = [];
    for (let i = lowerBound(vocabulary, term); vocabulary[i]?.startsWith(term); i++) {
      if (vocabulary[i] !== term) prefixed.push(vocabulary[i]);
    }
    prefixed
      .sort((a, b) => index.postings.get(b).length - index.postings.get(a).length)
      .slice(0, MAX_PREFIX_EXPANSIONS)
      .forEach(candidate => add(candidate, PASSAGE_PREFIX_WEIGHT));
  }
  compoundHalves(index, term).forEach(half => add(half, PASSAGE_COMPOUND_WEIGHT));
  return found;
}

const saturate = (tf, length, average) =>
  (tf * (PASSAGE_K1 + 1)) / (tf + PASSAGE_K1 * (1 - B + (B * length) / (average || 1)));

/** Rank the parts for weighted query terms: BM25, up to doubled by how many terms match. */
function rankParts(index, terms, allowed) {
  const scores = new Map();
  for (const { weight, docTerms } of terms) {
    const matched = new Map();
    for (const { list, weight: termWeight } of docTerms) {
      for (let i = 0; i < list.length; i += 2) {
        const part = index.parts[list[i]];
        if (allowed && !allowed.has(part.docId)) continue;
        const score = weight * termWeight * saturate(list[i + 1], part.length, index.avgLength);
        matched.set(list[i], (matched.get(list[i]) || 0) + score);
      }
    }
    for (const [partIndex, score] of matched) {
      const entry = scores.get(partIndex) || { score: 0, matched: 0 };
      entry.score += score;
      entry.matched++;
      scores.set(partIndex, entry);
    }
  }
  return [...scores]
    .map(([partIndex, { score, matched }]) => ({
      partIndex,
      score: score * (1 + matched / terms.length)
    }))
    .sort((a, b) => b.score - a.score || a.partIndex - b.partIndex);
}

/** How well a passage's own words match. */
function scorePassage(text, terms) {
  const words = tokenize(text);
  const tf = new Map();
  for (const word of words) tf.set(word, (tf.get(word) || 0) + 1);
  let score = 0;
  let matched = 0;
  for (const { weight, docTerms } of terms) {
    let own = 0;
    for (const { docTerm, weight: termWeight } of docTerms) {
      const count = tf.get(docTerm);
      if (count) own += weight * termWeight * saturate(count, words.length, PASSAGE_TERMS);
    }
    if (own) matched++;
    score += own;
  }
  return score * (1 + matched / terms.length);
}

/**
 * The passages of a corpus that answer `query`, best first: like
 * {@link collectHits}, but a long section gives only the paragraphs around the
 * match, not up to 6,000 characters. Parts are ranked by the same index;
 * passages of the best parts are then ranked by their own words and by their
 * part's score. Neighbouring passages come back as one hit. Section ids are
 * those of {@link collectHits}, so the rest of a section can be read by its id.
 *
 * @param {ReturnType<typeof buildCorpusIndex>} index
 * @param {string} query - The user's latest question
 * @param {{context?: string[], limit?: number, budgetChars?: number,
 *   minRelativeScore?: number, docIds?: Iterable<string>}} [options] - `context`:
 *   the user's questions before it, latest first; their words count less.
 *   `limit`: most passages; `minRelativeScore`: passages below this share of the
 *   best one are left out
 * @returns {Array<Object>} As {@link collectHits}, with `passages` (the texts a hit
 *   joins), `header` (the column names above rows of a table, part of `text`) and
 *   `partial` (its section holds more than the hit)
 */
export function collectPassages(
  index,
  query,
  {
    context = [],
    limit = 16,
    budgetChars = RESULT_BUDGET_CHARS,
    minRelativeScore = MIN_RELATIVE_SCORE,
    docIds
  } = {}
) {
  const weights = new Map();
  [query, ...context].forEach((text, i) => {
    const weight = i === 0 ? 1 : CONTEXT_WEIGHT * CONTEXT_DECAY ** (i - 1);
    for (const term of tokenize(text)) if (!weights.has(term)) weights.set(term, weight);
  });
  if (!weights.size || !index.parts.length) return [];
  const terms = [...weights].map(([term, weight]) => ({
    weight,
    docTerms: passageTerms(index, term)
  }));
  const ranked = rankParts(index, terms, docIds ? new Set(docIds) : null);
  const passages = [];
  for (const { partIndex, score } of ranked.slice(0, PASSAGE_PARTS)) {
    const texts = splitIntoParts(index.parts[partIndex].text, PASSAGE_CHARS);
    texts.forEach((text, at) => {
      // A heading that stands alone says nothing its hit's path does not.
      if (texts.length > 1 && HEADING_RE.test(text.trim())) return;
      const own = texts.length > 1 ? scorePassage(text, terms) : score;
      passages.push({ partIndex, at, text, score: score + PASSAGE_WEIGHT * own });
    });
  }
  passages.sort((a, b) => b.score - a.score || a.partIndex - b.partIndex || a.at - b.at);

  const joint = '\n\n';
  const chosen = new Map();
  let used = 0;
  let count = 0;
  const tableRows = new Map();
  for (const passage of passages) {
    if (count >= limit || passage.score < passages[0].score * minRelativeScore) break;
    const { docId } = index.parts[passage.partIndex];
    const isTable = isTableRows(passage.text);
    if (isTable && (tableRows.get(docId) || 0) >= MAX_TABLE_PASSAGES) continue;
    // Neighbours come back as one text: what joins them counts as well.
    const neighbours = (chosen.get(passage.partIndex) || []).filter(
      ({ at }) => Math.abs(at - passage.at) === 1
    ).length;
    // With a neighbour the column names may be counted twice, never too little.
    passage.header = isTable ? tableHeaderOf(index, passage.partIndex, passage.text) : '';
    const chars =
      passage.text.length +
      neighbours * joint.length +
      (passage.header ? passage.header.length + 1 : 0);
    if (used + chars > budgetChars) continue;
    if (isTable) tableRows.set(docId, (tableRows.get(docId) || 0) + 1);
    used += chars;
    count++;
    if (!chosen.has(passage.partIndex)) chosen.set(passage.partIndex, []);
    chosen.get(passage.partIndex).push(passage);
  }

  const hits = [];
  for (const [partIndex, members] of chosen) {
    const part = index.parts[partIndex];
    const section = index.sections[part.sectionIndex];
    members.sort((a, b) => a.at - b.at);
    const runs = [];
    for (const passage of members) {
      const run = runs.at(-1);
      if (run && run.at(-1).at + 1 === passage.at) run.push(passage);
      else runs.push([passage]);
    }
    for (const run of runs) {
      const { header } = run[0];
      const joined = run.map(passage => passage.text).join(joint);
      const text = header ? `${header}\n${joined}` : joined;
      hits.push({
        partIndex,
        docId: part.docId ?? null,
        sectionId: partId(section, part.part, part.partCount),
        title: section.title,
        path: [...section.path, section.title],
        part: part.part,
        partCount: part.partCount,
        text,
        passages: run.map(passage => passage.text),
        ...(header ? { header } : {}),
        partial: joined.length < part.text.length,
        score: Math.max(...run.map(passage => passage.score)),
        chars: text.length
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score || a.partIndex - b.partIndex);
}

function escapeAttribute(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

function partId(section, part, partCount) {
  return partCount > 1 && part > 1 ? `${section.id}#${part}` : section.id;
}

/**
 * The first place at or after `from` where `line` starts a line (only spaces
 * or tabs before it): `## Pricing details` is not found inside
 * `### Pricing details`, nor inside a longer line that merely contains it.
 * Walks the line starts forward, so a page of one huge line or of endless
 * repeats of the same text costs one pass, not one scan per candidate.
 *
 * @returns {number} The index, or -1
 */
function indexOfLine(text, line, from) {
  // The line that holds `from` starts at or before it.
  let lineStart = from > 0 ? text.lastIndexOf('\n', from - 1) + 1 : 0;
  while (lineStart <= text.length) {
    let at = lineStart;
    while (text[at] === ' ' || text[at] === '\t') at++;
    if (at >= from && text.startsWith(line, at)) return at;
    const newline = text.indexOf('\n', lineStart);
    if (newline === -1) return -1;
    lineStart = newline + 1;
  }
  return -1;
}

/**
 * Where each part of a one-document index starts in the text it was built
 * from, in characters: the first line of the part, searched forward from the
 * end of the previous one. Best effort: the splitter normalizes line breaks
 * and drops `<!-- Source: -->` markers, so a part that cannot be located is
 * `null`; the offsets that are found never run backwards. A part starts at a line
 * start; only a continuation of a line longer than a part may start inside one.
 *
 * @param {ReturnType<typeof getDocumentIndex>} index
 * @param {string} text - The text the index was built from
 * @returns {Array<number|null>} Indexed by part index
 */
export function partOffsets(index, text) {
  const offsets = [];
  let cursor = 0;
  for (const part of index.parts) {
    const firstLine = part.text.split('\n', 1)[0].slice(0, 200);
    let at = firstLine ? indexOfLine(text, firstLine, cursor) : -1;
    // A continuation of a line longer than a part starts inside that line, not at a
    // line start: its first characters are searched for as they are.
    if (at === -1 && firstLine && part.part > 1) at = text.indexOf(firstLine, cursor);
    if (at === -1) {
      offsets.push(null);
      continue;
    }
    offsets.push(at);
    cursor = at + firstLine.length;
  }
  return offsets;
}

function renderPart(index, partIndex, offsets = null) {
  const { sectionIndex, part, partCount, text } = index.parts[partIndex];
  const section = index.sections[sectionIndex];
  const attributes = [
    `id="${escapeAttribute(partId(section, part, partCount))}"`,
    `path="${escapeAttribute([...section.path, section.title].join(' › '))}"`
  ];
  const offset = offsets?.[partIndex];
  if (Number.isInteger(offset)) attributes.push(`offset="${offset}"`);
  if (partCount > 1) attributes.push(`part="${part}/${partCount}"`);
  if (section.file) attributes.push(`file="${escapeAttribute(section.file)}"`);
  return `<section ${attributes.join(' ')}>\n${text}\n</section>`;
}

/** The default measure of a result: its length in characters. */
const lengthOf = text => text.length;

/**
 * Indented list of section ids and titles, as deep as fits `budgetChars`.
 * @param {Object} index
 * @param {number} budgetChars - The budget, in the units `measure` counts
 * @param {(text: string) => number} [measure] - Size of a text (default: characters)
 * @param {Array<number|null>|null} [offsets] - {@link partOffsets}: each entry
 *   then names where its section starts (`@offset`), for a reader that pages by offset
 * @returns {string}
 */
export function renderOutline(index, budgetChars, measure = lengthOf, offsets = null) {
  const startOf = new Map();
  if (offsets) {
    index.parts.forEach((part, partIndex) => {
      if (part.part === 1 && Number.isInteger(offsets[partIndex])) {
        startOf.set(part.sectionIndex, offsets[partIndex]);
      }
    });
  }
  const line = (s, sectionIndex) =>
    `${'  '.repeat(Math.max(0, s.level - 1))}- ${s.id}: ${s.title}` +
    (startOf.has(sectionIndex) ? ` @${startOf.get(sectionIndex)}` : '');
  for (const maxLevel of [2, 1]) {
    const lines = index.sections
      .map((s, sectionIndex) => [s, sectionIndex])
      .filter(([s]) => s.level <= maxLevel)
      .map(([s, sectionIndex]) => line(s, sectionIndex));
    const text = lines.join('\n');
    if (measure(text) <= budgetChars) return text;
    if (maxLevel === 1) {
      let used = 0;
      const kept = [];
      for (const entry of lines) {
        const size = measure(entry) + 1;
        if (used + size > budgetChars - 40) break;
        kept.push(entry);
        used += size;
      }
      return `${kept.join('\n')}\n… ${lines.length - kept.length} more sections`;
    }
  }
  return '';
}

/**
 * Find the first part of the section `ref` names: a section id, optionally
 * with `#n` for its n-th part, or a heading title.
 * @returns {number} part index, or -1
 */
function findPart(index, ref) {
  const wanted = String(ref).trim();
  const match = PART_SUFFIX_RE.exec(wanted);
  const name = match ? match[1] : wanted;
  const partNumber = match ? Number(match[2]) : 1;

  const lower = name.toLowerCase();
  const slug = slugify(name);
  const candidates = [
    s => s.id === name,
    s => s.id === slug,
    s => s.title.toLowerCase() === lower,
    s => s.title.toLowerCase().includes(lower)
  ];
  for (const matches of candidates) {
    const sectionIndex = index.sections.findIndex(matches);
    if (sectionIndex === -1) continue;
    const first = index.parts.findIndex(p => p.sectionIndex === sectionIndex);
    const part = Math.min(Math.max(partNumber, 1), index.parts[first].partCount);
    return first + part - 1;
  }
  return -1;
}

const formatNumber = n => Math.round(n).toLocaleString('en-US');

function tooLargeNote(name, index) {
  return (
    `"${name}" is too large to return in full ` +
    `(~${formatNumber(index.tokens)} tokens in ${formatNumber(index.sections.length)} sections).`
  );
}

const USAGE_NOTE =
  'Call this tool again with `query` set to other keywords to search for something else, ' +
  'or with `section` set to a section id to read that section and its subsections ' +
  '(an id ending in "#2", "#3", … continues a long section).';

function outlineResult(index, lead, budgetChars, measure = lengthOf) {
  const header =
    `${lead}\n\nPass \`query\` with keywords from the question to get the sections that ` +
    'match it, or `section` with an id from this outline to read that section.\n\nOutline:\n';
  return {
    text: header + renderOutline(index, budgetChars - measure(header), measure),
    sections: []
  };
}

/** Id of a part, as the model passes it back in `section`. */
function idOfPart(index, partIndex) {
  const { sectionIndex, part, partCount } = index.parts[partIndex];
  return partId(index.sections[sectionIndex], part, partCount);
}

/**
 * Index after the last part of the section that `start` belongs to and of its
 * subsections: the next heading of the same or a higher level.
 */
function subtreeEnd(index, start) {
  const { level } = index.sections[index.parts[start].sectionIndex];
  const docId = index.parts[start].docId ?? null;
  let end = start + 1;
  while (end < index.parts.length) {
    const { part, sectionIndex } = index.parts[end];
    // A corpus index strings documents together: the next document's first
    // heading is not a subsection of this one, whatever its level.
    if ((index.parts[end].docId ?? null) !== docId) break;
    if (part === 1 && index.sections[sectionIndex].level <= level) break;
    end++;
  }
  return end;
}

/** The passage of a part the sources panel shows: its text under its heading path. */
function passageOf(index, partIndex, offsets) {
  const { sectionIndex, text } = index.parts[partIndex];
  const section = index.sections[sectionIndex];
  const offset = offsets?.[partIndex];
  return {
    id: idOfPart(index, partIndex),
    path: [...section.path, section.title].join(' › '),
    text,
    ...(Number.isInteger(offset) ? { offset } : {})
  };
}

/**
 * The best-matching groups of parts for a ranked result, best first, within a
 * budget. A short hit (mostly a heading) brings its subsections along.
 *
 * @param {{fitFirst?: boolean, maxGroups?: number}} [options] - `fitFirst`: when no group
 *   fits whole, return a verbatim start of the best one instead of nothing; `maxGroups`:
 *   the most groups returned
 */
function rankedGroups(
  index,
  ranked,
  budgetChars,
  measure,
  offsets,
  { fitFirst = false, maxGroups = MAX_SEARCH_RESULTS } = {}
) {
  const best = ranked[0].score;
  const included = new Set();
  const groups = [];
  let used = 0;
  let oversize = null;
  for (const { partIndex, score } of ranked) {
    if (groups.length >= maxGroups || score < best * MIN_RELATIVE_SCORE) break;
    if (included.has(partIndex)) continue;

    // A short hit is mostly a heading ("Version 5.5.11 › Breaking Changes")
    // whose content sits in its subsections, so bring those along.
    const members = [partIndex];
    const hit = index.parts[partIndex];
    let note = '';
    if (hit.partCount === 1 && hit.text.length < EXPAND_BELOW_CHARS) {
      let chars = hit.text.length;
      const end = subtreeEnd(index, partIndex);
      for (let i = partIndex + 1; i < end; i++) {
        if (included.has(i)) continue;
        if (chars + index.parts[i].text.length > MAX_PART_CHARS) {
          note =
            `\n\n(More subsections follow: call this tool again with \`section\` set to ` +
            `"${idOfPart(index, partIndex)}" to read all of them.)`;
          break;
        }
        members.push(i);
        chars += index.parts[i].text.length;
      }
    }

    const rendered = members.map(i => renderPart(index, i, offsets)).join('\n\n') + note;
    const size = measure(rendered) + 2;
    if (used + size > budgetChars) {
      // Remembered, not cut yet: a lower-ranked group may still fit whole.
      if (!oversize) oversize = { partIndex };
      continue;
    }
    members.forEach(i => included.add(i));
    groups.push({ members, rendered });
    used += size;
  }
  // Nothing fits whole: keep the start of the best group, verbatim, rather than nothing.
  if (fitFirst && !groups.length && oversize) {
    const cut = cutToFit(renderPart(index, oversize.partIndex, offsets), budgetChars, measure);
    if (cut) {
      groups.push({ members: [oversize.partIndex], rendered: cut.rendered, shown: cut.shown });
    }
  }
  return groups;
}

/** The passages of the groups of a result, for the sources panel: what the model saw of each. */
function passagesOfGroups(index, groups, offsets) {
  return groups.flatMap(group =>
    group.members.map(partIndex => {
      const passage = passageOf(index, partIndex, offsets);
      return group.shown === undefined ? passage : { ...passage, text: group.shown };
    })
  );
}

/**
 * The start of a rendered part, closed with a marker, within `budgetChars`.
 * @returns {{rendered: string, shown: string}|null} The cut part and the text of the
 *   part it still holds; null when the budget is too small to hold anything useful
 */
function cutToFit(rendered, budgetChars, measure) {
  if (budgetChars < 100) return null;
  const close = '\n[…]\n</section>';
  const opening = rendered.slice(0, rendered.indexOf('>\n') + 2);
  let cut = rendered.slice(0, Math.max(0, budgetChars - 40));
  while (cut && measure(cut + close) + 2 > budgetChars) {
    cut = cut.slice(0, Math.floor(cut.length * 0.9));
  }
  return cut ? { rendered: cut + close, shown: cut.slice(opening.length) } : null;
}

function searchResult(index, name, query, budgetChars, measure = lengthOf) {
  const ranked = searchDocument(index, query);
  if (!ranked.length) {
    return outlineResult(
      index,
      `${tooLargeNote(name, index)} No section matches "${query}". Try other keywords ` +
        '(synonyms, English terms, configuration keys) or pick a section from the outline.',
      budgetChars,
      measure
    );
  }

  const groups = rankedGroups(index, ranked, budgetChars, measure, null);
  const header =
    `${tooLargeNote(name, index)} These are the parts of it that best match "${query}", ` +
    `best match first. ${USAGE_NOTE}`;
  return {
    text: `${header}\n\n${groups.map(g => g.rendered).join('\n\n')}`,
    sections: groups.flatMap(g => g.members.map(i => idOfPart(index, i))),
    passages: passagesOfGroups(index, groups, null)
  };
}

/** The outline's share of a focused result, and the most it may take. */
const FOCUS_OUTLINE_SHARE = 0.25;
const FOCUS_OUTLINE_MAX_CHARS = 8000;
/** Below this budget a focused result is sections only: no room for an outline. */
const FOCUS_OUTLINE_MIN_BUDGET = 2000;

/**
 * The sections of a long text that answer `focus`, verbatim and best match
 * first, followed by an outline of the whole text. Every part is rendered as a
 * `<section id path [offset]>` block, so a citation and a follow-up read can
 * name it. Without a match the result is the outline alone (`sections` empty).
 */
function focusResult(index, name, focus, budgetChars, measure, { offsets, hint, compact }) {
  const ranked = searchDocument(index, focus);
  if (!ranked.length) {
    return outlineResult(
      index,
      `${tooLargeNote(name, index)} No section matches "${focus}".`,
      budgetChars,
      measure
    );
  }
  // A compact result (one of several pages a search returns) spends its small
  // budget on the sections: a one-line header and no outline.
  const header = compact
    ? 'Excerpts, verbatim, best match first.'
    : `${tooLargeNote(name, index)} These are excerpts of it, verbatim, that best match ` +
      `"${focus}", best match first.${hint ? ` ${hint}` : ''}`;
  const outlineBudget =
    !compact && budgetChars >= FOCUS_OUTLINE_MIN_BUDGET
      ? Math.min(FOCUS_OUTLINE_MAX_CHARS, Math.floor(budgetChars * FOCUS_OUTLINE_SHARE))
      : 0;
  const outline = outlineBudget ? renderOutline(index, outlineBudget, measure, offsets) : '';
  const outlineBlock = outline
    ? `\n\nOutline of the whole text${offsets ? ' (@ marks where a section starts)' : ''}:\n${outline}`
    : '';
  const room = budgetChars - measure(header) - measure(outlineBlock) - 2;
  const groups = rankedGroups(index, ranked, room, measure, offsets, {
    fitFirst: true,
    // A larger budget holds more sections than a search result lists.
    maxGroups: Math.max(MAX_SEARCH_RESULTS, Math.floor(budgetChars / MAX_PART_CHARS))
  });
  return {
    text: `${header}\n\n${groups.map(g => g.rendered).join('\n\n')}${outlineBlock}`,
    sections: groups.flatMap(g => g.members.map(i => idOfPart(index, i))),
    passages: passagesOfGroups(index, groups, offsets)
  };
}

function sectionResult(index, name, ref, budgetChars, measure = lengthOf) {
  const start = findPart(index, ref);
  if (start === -1) {
    return outlineResult(
      index,
      `${tooLargeNote(name, index)} There is no section "${ref}".`,
      budgetChars,
      measure
    );
  }

  const end = subtreeEnd(index, start);
  const rendered = [];
  const ids = [];
  let used = 0;
  let next = start;
  while (next < end) {
    const text = renderPart(index, next);
    const size = measure(text) + 2;
    if (rendered.length && used + size > budgetChars) break;
    rendered.push(text);
    ids.push(idOfPart(index, next));
    used += size;
    next++;
  }

  let footer = '';
  if (next < end) {
    const id = idOfPart(index, next);
    footer = `\n\nThe section continues: call this tool again with \`section\` set to "${id}".`;
    // Reading that id returns its own section and subsections only, so the
    // sections after it that the requested one still spans are named too:
    // every omitted part stays one call away.
    const after = [];
    let at = subtreeEnd(index, next);
    while (at < end && after.length < MAX_CONTINUATIONS) {
      after.push(idOfPart(index, at));
      at = subtreeEnd(index, at);
    }
    if (after.length) {
      const more = at < end ? ', and the sections after them in the outline' : '';
      footer += ` After it, read ${after.map(entry => `"${entry}"`).join(', ')}${more}.`;
    }
  }
  return {
    text: `${tooLargeNote(name, index)} ${USAGE_NOTE}\n\n${rendered.join('\n\n')}${footer}`,
    sections: ids,
    passages: Array.from({ length: ids.length }, (_, i) => passageOf(index, start + i, null))
  };
}

/**
 * Pick what one tool call returns from a text source.
 *
 * @param {string} content - The source's full text
 * @param {Object} [options]
 * @param {string} [options.query] - Keywords to search for
 * @param {string} [options.section] - Section id (or title) to read
 * @param {string} [options.focus] - The question being researched: the sections that
 *   answer it, verbatim, best first, with an outline of the whole text. Ranked like
 *   `query`; `section` wins over it, it wins over `query`
 * @param {boolean} [options.withOffsets] - Name each focused section's start in
 *   `content` (character offset), for a caller that pages the text by offset
 * @param {string} [options.hint] - What a focused result tells the model to do next
 * @param {boolean} [options.cacheIndex=true] - Whether the text's index is kept for the
 *   next call; off for a text that is read once
 * @param {boolean} [options.compact] - A focused result without outline and with a
 *   one-line header, for a caller that returns many small excerpts
 * @param {string} [options.name] - Source name, used in the result's notes
 * @param {number} [options.budgetChars] - Most characters to return, or most of
 *   whatever `measure` counts
 * @param {(text: string) => number} [options.measure] - Size of a text against the
 *   budget (default: its length in characters); a caller bounded in serialized
 *   bytes passes a byte count, so a text that is short in characters but long in
 *   bytes is outlined and read in sections instead of returned whole
 * @returns {{content: string, retrieval: Object, passages?: Array<{id: string,
 *   path: string, text: string, offset?: number}>}} The text to return, a description
 *   of how it was chosen (`mode`: full, search, focus, section, outline) and the
 *   passages it holds, for the sources panel
 */
export function selectContent(content, options = {}) {
  const text = typeof content === 'string' ? content : '';
  const { name = 'This source', budgetChars = RESULT_BUDGET_CHARS } = options;
  const measure = typeof options.measure === 'function' ? options.measure : lengthOf;
  const query = typeof options.query === 'string' ? options.query.trim() : '';
  const section = typeof options.section === 'string' ? options.section.trim() : '';
  const focus = typeof options.focus === 'string' ? options.focus.trim() : '';

  // Both measures are at least the length of the text, so a text longer than
  // the budget needs no measuring (serializing 10 MB takes 100 ms).
  if (text.length <= budgetChars && measure(text) <= budgetChars) {
    return { content: text, retrieval: { mode: 'full' } };
  }

  // `cacheIndex: false` for a text read once, such as one of many pages a search
  // returns: indexing it must not push the indexes of the documents being read out
  // of the cache.
  const index =
    options.cacheIndex === false ? indexDocuments([{ id: null, text }]) : getDocumentIndex(text);
  let mode;
  let result;
  if (section) {
    mode = 'section';
    result = sectionResult(index, name, section, budgetChars, measure);
  } else if (focus) {
    mode = 'focus';
    const offsets = options.withOffsets === true ? partOffsets(index, text) : null;
    result = focusResult(index, name, focus, budgetChars, measure, {
      offsets,
      hint: options.hint,
      compact: options.compact === true
    });
  } else if (query) {
    mode = 'search';
    result = searchResult(index, name, query, budgetChars, measure);
  } else {
    mode = 'outline';
    result = outlineResult(
      index,
      `${tooLargeNote(name, index)} This is its outline.`,
      budgetChars,
      measure
    );
  }

  return {
    content: result.text,
    retrieval: {
      mode: result.sections.length ? mode : 'outline',
      ...(query ? { query } : {}),
      ...(focus && !section ? { focus } : {}),
      ...(section ? { section } : {}),
      sections: result.sections,
      totalSections: index.sections.length,
      totalTokens: index.tokens,
      returnedTokens: estimateTokens(result.text)
    },
    ...(result.passages?.length ? { passages: result.passages } : {})
  };
}
