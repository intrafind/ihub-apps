// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import webSearchService from '../../services/WebSearchService.js';
import { normalizeFocus } from '../../services/knowledge/focusQuery.js';
import { readWebPage } from '../../services/pageReader/pageReader.js';
import { reportToolCallSources } from '../../services/sources/toolCallScope.js';
import { PAGE_SOURCE_NOTICE } from '../../services/pageReader/sourceNotice.js';
import { BOT_PROTECTION_CODE } from '../../services/pageReader/botProtection.js';
import logger from '../../utils/logger.js';

/**
 * Shared body of the script-backed web search tools (`braveSearch`,
 * `staanSearch`): run a query through {@link webSearchService}
 * and, when asked, fetch and trim the pages behind the top results.
 *
 * The tools differ only in which provider they name and how they log, so the
 * result shape — and the summary the model reads — stays identical across
 * providers. That is what lets an app swap `websearch.provider` without the
 * model seeing a different contract.
 *
 * ## Result shape
 *
 * Every result is normalized to `{ title, url, description, hostname }` plus,
 * where the provider returned them, `publishedDate` (ISO 8601), `age`
 * (Brave's own label, e.g. "2 days ago"), `snippets` (extra excerpts) and
 * `favicon`. The chat's source cards are drawn from these fields
 * (`services/sources/producers/web.js`).
 *
 * With `extractContent`, the pages behind the best results are read and their
 * text is put on the result itself, so the model gets every result once:
 * `contentExtracted: true` and `content` (plus `truncated` / `nextOffset` when
 * the page has more), or `contentExtracted: false` and `extractionErrorCode`
 * when the page could not be read. A result whose page was not tried has
 * neither. Pages are read in result order until `maxPages` of them gave text:
 * about one page in four cannot be read (bot protection, timeouts, scripts
 * only), and the next result then takes its place. Small local models pay for
 * every character, so what only the chat's source cards need (`favicon`) is
 * reported beside the result, and a result carries its `snippets` only while
 * its page was not read.
 *
 * ## Filters
 *
 * `freshness` (`day` | `week` | `month` | `year`) and `includeDomains` work
 * with every provider: a provider that filters natively gets the parameter
 * (Brave `freshness`, Staan `include_domains`); for the others, domains become
 * `site:` operators in the query, and freshness drops the dated results that
 * are too old — undated ones are kept, and the result says so.
 *
 * @module tools/lib/searchWithExtraction
 */

/** Values of the `freshness` filter, with the window each one allows. */
export const FRESHNESS_WINDOWS_MS = Object.freeze({
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 31 * 24 * 60 * 60 * 1000,
  year: 366 * 24 * 60 * 60 * 1000
});

/**
 * How far ahead of now a result's date may be and still count as current: a
 * date without a time, from a time zone ahead of UTC, reads as up to 14 hours
 * in the future. Later than that, the date is wrong or the page is not out yet.
 */
const FUTURE_DATE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/** Pages a search reads when the caller names no number. */
export const DEFAULT_MAX_PAGES = 3;

/** Extra excerpts kept per result when the search also reads pages. */
const MAX_SNIPPETS_BESIDE_PAGES = 3;

/** A page that takes longer gets the next result's page started beside it. */
const SLOW_PAGE_MS = 3_000;

/** The longest a search waits for its pages. */
const READ_DEADLINE_MS = 12_000;

/** Most domains one search may be restricted to. */
export const MAX_INCLUDE_DOMAINS = 10;

/**
 * @param {unknown} value - `day` | `week` | `month` | `year` (any case), or anything else
 * @returns {'day'|'week'|'month'|'year'|null}
 */
export function normalizeFreshness(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return Object.hasOwn(FRESHNESS_WINDOWS_MS, key) ? key : null;
}

/**
 * Domains to restrict a search to, as bare host names: accepts an array or a
 * comma-separated string, with or without scheme, `www.` or path.
 * @param {unknown} value
 * @returns {string[]} at most {@link MAX_INCLUDE_DOMAINS}, deduplicated
 */
export function normalizeDomains(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const out = [];
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    let host = entry.trim().toLowerCase();
    if (!host) continue;
    host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^site:/, '');
    host = host.split(/[/?#]/)[0].replace(/^www\./, '');
    if (!/^[a-z0-9.-]+\.[a-z0-9-]{2,}$/.test(host)) continue;
    if (!out.includes(host)) out.push(host);
    if (out.length >= MAX_INCLUDE_DOMAINS) break;
  }
  return out;
}

/**
 * The query with `site:` operators for providers that cannot restrict
 * domains themselves: `query site:a.com`, or `query (site:a.com OR site:b.com)`.
 * @param {string} query
 * @param {string[]} domains - normalized
 * @returns {string}
 */
export function withSiteFilter(query, domains) {
  if (!domains.length) return query;
  const clause =
    domains.length === 1
      ? `site:${domains[0]}`
      : `(${domains.map(domain => `site:${domain}`).join(' OR ')})`;
  return `${query} ${clause}`;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * One provider result in the shared shape (see the module doc). Unknown
 * fields are dropped so a provider cannot leak its whole payload to the model.
 * @param {Object} item
 * @returns {Object|null} null when the result has no URL
 */
export function normalizeSearchResult(item) {
  if (!item || typeof item.url !== 'string' || !item.url) return null;
  const result = {
    title: typeof item.title === 'string' ? item.title : '',
    url: item.url,
    description: typeof item.description === 'string' ? item.description : '',
    hostname:
      typeof item.hostname === 'string' && item.hostname
        ? item.hostname.replace(/^www\./, '')
        : hostOf(item.url)
  };
  if (typeof item.publishedDate === 'string' && !Number.isNaN(Date.parse(item.publishedDate))) {
    result.publishedDate = item.publishedDate;
  }
  if (typeof item.age === 'string' && item.age) result.age = item.age;
  if (Array.isArray(item.snippets) && item.snippets.length) result.snippets = item.snippets;
  if (typeof item.favicon === 'string' && item.favicon) result.favicon = item.favicon;
  if (typeof item.language === 'string' && item.language) result.language = item.language;
  return result;
}

/**
 * Drop results whose date lies outside the freshness window (older than it,
 * or more than a day in the future); results without a date are kept
 * (nothing says they are old).
 * @param {Object[]} results - normalized
 * @param {'day'|'week'|'month'|'year'} freshness
 * @param {number} [now=Date.now()]
 * @returns {{results: Object[], dropped: number}}
 */
export function filterByFreshness(results, freshness, now = Date.now()) {
  const windowMs = FRESHNESS_WINDOWS_MS[freshness];
  if (!windowMs) return { results, dropped: 0 };
  const kept = results.filter(result => {
    const time = Date.parse(result.publishedDate || '');
    if (Number.isNaN(time)) return true;
    const age = now - time;
    return age >= -FUTURE_DATE_TOLERANCE_MS && age <= windowMs;
  });
  return { results: kept, dropped: results.length - kept.length };
}

/**
 * @param {Object} params
 * @param {string} params.query - Search terms (already resolved from `query`/`q`)
 * @param {string} params.provider - Provider id registered with the search service
 * @param {string} params.component - Component name used in log lines
 * @param {boolean} [params.extractContent=false] - Fetch page content for the results
 * @param {number} [params.maxResults=10] - Cap on results returned
 * @param {number} [params.maxPages=3] - With `extractContent`: how many readable pages to
 *   return the text of
 * @param {number} [params.contentMaxLength=3000] - Characters of content kept per page
 * @param {string} [params.focus] - The question being researched. With `extractContent`, a
 *   page longer than `contentMaxLength` is returned as the sections that answer it
 *   (verbatim) instead of its first `contentMaxLength` characters; a page where none
 *   matches is read from the start. Without it the query is the focus: models, small
 *   ones above all, leave the parameter out
 * @param {string} [params.freshness] - `day` | `week` | `month` | `year`
 * @param {string[]|string} [params.includeDomains] - Restrict results to these domains
 * @param {string} [params.chatId] - Chat id, for progress events
 * @param {Object} [params.searchOptions] - Extra provider options (e.g. `language`)
 * @returns {Promise<Object>} Search results, optionally with extracted page content
 */
export default async function searchWithExtraction({
  query,
  provider,
  component,
  extractContent = false,
  maxResults = 10,
  maxPages = DEFAULT_MAX_PAGES,
  contentMaxLength = 3000,
  focus,
  freshness,
  includeDomains,
  chatId,
  searchOptions = {}
}) {
  const searchProvider = webSearchService.getProvider(provider);
  const nativeFreshness = Boolean(searchProvider?.supportsFreshness?.());
  const nativeDomains = Boolean(searchProvider?.supportsDomainFilter?.());

  const age = normalizeFreshness(freshness);
  const domains = normalizeDomains(includeDomains ?? searchOptions.includeDomains);
  const providerQuery = nativeDomains ? query : withSiteFilter(query, domains);

  const rawResults = await webSearchService.search(providerQuery, {
    ...searchOptions,
    ...(nativeDomains && domains.length ? { includeDomains: domains } : {}),
    ...(nativeFreshness && age ? { freshness: age } : {}),
    provider,
    chatId
  });

  let normalized = (rawResults?.results || []).map(normalizeSearchResult).filter(Boolean);
  let note;
  if (age && !nativeFreshness) {
    const filtered = filterByFreshness(normalized, age);
    normalized = filtered.results;
    note =
      `This search engine cannot filter by date, so results dated outside the last ${age} ` +
      `were dropped (${filtered.dropped}) and results without a date were kept.`;
  }

  // Truncate to maxResults to honour the configured limit
  const results = normalized.slice(0, maxResults);
  const filters =
    age || domains.length
      ? {
          ...(age ? { freshness: age } : {}),
          ...(domains.length ? { includeDomains: domains } : {})
        }
      : undefined;
  const extras = {
    ...(filters ? { filters } : {}),
    ...(note ? { note } : {}),
    // Titles, descriptions and pages are the sites' own words: said once for the whole search,
    // with or without content extraction, and not at all when nothing was found.
    ...(results.length ? { sourceNotice: PAGE_SOURCE_NOTICE } : {})
  };

  if (!extractContent) {
    return { query, results, ...extras };
  }

  if (results.length === 0) {
    return { query, results: [], summary: 'No search results found.', ...extras };
  }

  logger.info('Extracting content from search results', {
    component,
    count: results.length,
    maxPages
  });
  const pages = await readPages(results, maxPages, async result => {
    try {
      return {
        page: await readWebPage({
          url: result.url,
          maxLength: contentMaxLength,
          focus: normalizeFocus(focus) || normalizeFocus(query),
          // No outline per page: every page of the search would carry one.
          outline: false,
          language: searchOptions.language,
          chatId
        })
      };
    } catch (error) {
      logger.warn('Failed to extract content from URL', { component, url: result.url, error });
      return { error };
    }
  });

  reportFavicons(results);
  const merged = results.map((result, index) => withPageText(result, pages.get(index)));
  const readCount = merged.filter(item => item.contentExtracted === true).length;
  const failedCount = merged.filter(item => item.contentExtracted === false).length;

  return {
    query,
    results: merged,
    summary: summaryOf(merged, query, readCount, failedCount),
    stats: {
      totalSearchResults: merged.length,
      successfulExtractions: readCount,
      failedExtractions: failedCount
    },
    ...extras
  };
}

/**
 * Read pages in result order until `maxPages` of them gave text. An unreadable
 * page is replaced by the next result's, and so is one that takes longer than
 * {@link SLOW_PAGE_MS}: the slow one still counts when it arrives in time.
 * After {@link READ_DEADLINE_MS} the search goes on with what it has.
 *
 * @param {Object[]} results
 * @param {number} maxPages
 * @param {(result: Object) => Promise<{page?: Object, error?: Error}>} read - never rejects
 * @returns {Promise<Map<number, {page?: Object, error?: Error}>>} by result index
 */
function readPages(results, maxPages, read) {
  return new Promise(resolve => {
    const outcomes = new Map();
    const timers = new Set();
    let next = 0;
    let waitingFor = 0;
    let running = 0;
    let readable = 0;
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      for (const timer of timers) clearTimeout(timer);
      resolve(outcomes);
    };
    const later = (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timers.add(timer);
      return timer;
    };
    const start = () => {
      const index = next++;
      running += 1;
      waitingFor += 1;
      let waiting = true;
      const stopWaiting = () => {
        if (waiting) waitingFor -= 1;
        waiting = false;
      };
      const slow = later(() => {
        stopWaiting();
        fill();
      }, SLOW_PAGE_MS);
      read(results[index]).then(outcome => {
        clearTimeout(slow);
        stopWaiting();
        running -= 1;
        if (finished) return;
        outcomes.set(index, outcome);
        if (hasText(outcome.page)) readable += 1;
        fill();
      });
    };
    const fill = () => {
      if (finished) return;
      while (next < results.length && readable + waitingFor < maxPages) start();
      if (readable >= maxPages || running === 0) finish();
    };
    later(finish, READ_DEADLINE_MS);
    fill();
  });
}

function hasText(page) {
  return typeof page?.content === 'string' && page.content.trim().length > 0;
}

/**
 * A result with what came of reading its page (see the module doc).
 * @param {Object} result - normalized
 * @param {{page?: Object, error?: Error}} [outcome] - undefined when the page was not tried
 * @returns {Object}
 */
function withPageText(result, outcome) {
  const { favicon: _favicon, snippets, ...hit } = result;
  if (hasText(outcome?.page)) {
    const { content, truncated, nextOffset, publishedDate } = outcome.page;
    return {
      ...hit,
      ...(!hit.publishedDate && publishedDate ? { publishedDate } : {}),
      contentExtracted: true,
      content,
      ...(truncated ? { truncated: true } : {}),
      ...(nextOffset ? { nextOffset } : {})
    };
  }
  return {
    ...hit,
    ...(snippets ? { snippets: snippets.slice(0, MAX_SNIPPETS_BESIDE_PAGES) } : {}),
    ...(outcome
      ? {
          contentExtracted: false,
          // Which kind of failure it was, so the model can still use the title
          // and description and say the page content was unavailable.
          extractionErrorCode: outcome.error?.code || (outcome.page ? 'NO_CONTENT' : 'UNKNOWN'),
          ...(outcome.error?.code === BOT_PROTECTION_CODE ? { extractionRetryable: false } : {})
        }
      : {})
  };
}

/** The sites' icons go to the chat's source cards only, not to the model. */
function reportFavicons(results) {
  const items = results
    .filter(result => result.favicon)
    .map(({ url, favicon }) => ({ provider: 'web', kind: 'page', url, favicon }));
  if (items.length) reportToolCallSources(items);
}

/** What the model reads about the search as a whole. */
function summaryOf(results, query, readCount, failedCount) {
  const blockedHosts = [
    ...new Set(
      results
        .filter(item => item.extractionErrorCode === BOT_PROTECTION_CODE)
        .map(item => item.hostname)
        .filter(Boolean)
    )
  ];
  return [
    `Found ${results.length} results for "${query}".`,
    `The text of ${readCount} pages is included (contentExtracted true)` +
      (failedCount ? `; ${failedCount} could not be read.` : '.'),
    'Of the other results you have only the excerpt. When a fact you need is in none of them, ' +
      'search again with other words or open the most fitting page before you answer.',
    blockedHosts.length
      ? `${blockedHosts.join(', ')} block automated access (extractionErrorCode ${BOT_PROTECTION_CODE}): ` +
        'the page content of those results is unavailable, so use only their title and description. ' +
        'Do not retry or open other URLs on those hosts; tell the user the content could not be read.'
      : ''
  ]
    .filter(Boolean)
    .join(' ');
}
