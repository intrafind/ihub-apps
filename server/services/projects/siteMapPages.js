// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The pages a website's sitemap names, for the site search of the URL picker:
 * how large the searched part of the site is, and which pages its links did
 * not reach.
 *
 * Reads the sitemaps the way the website corpus does (`websiteCorpus/sitemap.js`:
 * the `Sitemap:` lines of robots.txt or the usual places, indexes followed,
 * bounded in files and size, nothing fetched off the site), but on the crawl's
 * own request queue.
 *
 * @module services/projects/siteMapPages
 */
import { collectSiteUrls } from '../websiteCorpus/sitemap.js';
import { fetchSitemapText } from '../websiteCorpus/fetch.js';
import { onSite, siteKeyOf } from '../websiteCorpus/urls.js';
import { CRAWL_THROTTLE_ID, inCrawlScope } from './siteCrawler.js';

/** How long reading the sitemaps may take: a crawl has 25 seconds for everything. */
export const SITEMAP_DEADLINE_MS = 12_000;

/** Most addresses kept of a sitemap; the rest is only counted. */
const MAX_SITEMAP_PAGES = 20_000;

/** The places a sitemap is looked for when robots.txt names none; most sites lack one of them. */
const USUAL_PLACES = /\/sitemap(_index)?\.xml$/;

/** The folder of a scope's path with its slash, or '' for the whole site. */
function folderOf(path) {
  if (!path || path === '/') return '';
  return path.endsWith('/') ? path : `${path}/`;
}

/**
 * The pages a site's sitemap names inside a crawl's scope.
 *
 * @param {{origin: string, path: string|null}} scope - From `crawlScope`.
 * @param {string|null} robotsText - The site's robots.txt, for its `Sitemap:` lines.
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.deadlineMs]
 * @param {(url: string, options: {signal: AbortSignal, throttleId: string}) =>
 *   Promise<string|null>} [options.fetchText] - Test seam
 * @returns {Promise<{urls: string[], more: number, complete: boolean}|null>} `more`:
 *   pages past the {@link MAX_SITEMAP_PAGES} kept; `complete`: every sitemap file was
 *   read to its end. Null when the site has no sitemap that names a page in the scope.
 */
export async function readSitemapPages(
  scope,
  robotsText,
  { signal, deadlineMs = SITEMAP_DEADLINE_MS, fetchText = fetchSitemapText } = {}
) {
  const limits = [AbortSignal.timeout(deadlineMs), ...(signal ? [signal] : [])];
  const stop = AbortSignal.any(limits);
  const siteKey = siteKeyOf(new URL(scope.origin));
  const found = await collectSiteUrls({
    siteUrl: scope.origin,
    // Applied before `maxUrls`, which must not be spent on pages outside the scope.
    // A folder scope can come without its slash (`/docs`); the page of that address
    // is the start page, which is listed already.
    prefix: folderOf(scope.path),
    robotsText,
    maxUrls: MAX_SITEMAP_PAGES,
    fetchText: url =>
      stop.aborted
        ? Promise.resolve(null)
        : fetchText(url, { signal: stop, throttleId: CRAWL_THROTTLE_ID })
  });
  const urls = new Set();
  for (const url of found.urls) {
    // A sitemap often names the other form of the host (`www.`, http): the crawl
    // reads the site under the origin its start page was read from.
    const parsed = new URL(url);
    const own = onSite(url, siteKey) ? `${scope.origin}${parsed.pathname}${parsed.search}` : url;
    if (inCrawlScope(own, scope)) urls.add(own);
  }
  if (urls.size === 0) return null;
  return {
    urls: [...urls],
    more: found.skipped.overLimit,
    complete:
      !stop.aborted &&
      !found.cutOff &&
      found.failed.every(url => found.usedFallback && USUAL_PLACES.test(new URL(url).pathname))
  };
}
