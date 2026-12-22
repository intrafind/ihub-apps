// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import { comparableUrl } from '../../utils/projectItems';
import CheckableList from './CheckableList';
import { HINT_CLASS, INPUT_CLASS, LABEL_CLASS, SECONDARY_BUTTON } from './dialogStyles';

/** Choices of the crawl options; the admin's limit cuts the pages (depth 3 is the server's bound). */
const DEPTH_CHOICES = [1, 2, 3];
const PAGE_CHOICES = [25, 50, 100, 200, 500];
const DEFAULT_DEPTH = 2;
const DEFAULT_MAX_PAGES = 50;

/** The server's default of `limits.maxCrawlPages`. */
const DEFAULT_PAGE_LIMIT = 200;

/** The choices of "At most": those below the admin's limit, and the limit itself. */
function pageChoices(limit) {
  return [...PAGE_CHOICES.filter(choice => choice < limit), limit];
}

/**
 * The search with the pages of one more request. Each page names the crawl that
 * read it (`crawlId`), which the server stores it from.
 */
function withFoundPages(found, outcome) {
  const known = new Set((found.pages || []).map(page => page.url));
  const fresh = (outcome.pages || [])
    .filter(page => !known.has(page.url))
    .map(page => (outcome.crawlId ? { ...page, crawlId: outcome.crawlId } : page));
  return { ...found, ...outcome, pages: [...(found.pages || []), ...fresh] };
}

/** The part of a site a crawl searched, as an address: `https://x.com/docs/…`. */
function scopeLabel(scope) {
  if (!scope?.origin) return '';
  const path = scope.path || '/';
  return `${scope.origin}${path}${path.endsWith('/') ? '…' : ''}`;
}

/**
 * "Find more pages" in the URL tab, behind a disclosure so the one-page flow
 * stays short: follows the links of the page in the URL field that stay on
 * the same website, lists the pages found, and lets the user tick the ones
 * to add — each becomes its own URL item. It says how large the website is, and
 * "Find more" goes on where the search stopped, up to the admin's limit.
 *
 * The list belongs to the URL it was found for: a crawl that answers after
 * the URL was edited is dropped, and editing the URL clears the list (the
 * picker clears the selection with it). No more pages can be ticked than the
 * project has room for.
 *
 * @param {Object} props
 * @param {string} props.url - The URL in the field.
 * @param {(url: string, options: {maxPages: number, maxDepth: number, samePath: boolean,
 *   otherHostDocuments: boolean}|{maxPages: number, continueFrom: string},
 *   request: {signal: AbortSignal})
 *   => Promise<{ok: boolean, pages?: Array<Object>, truncated?: boolean,
 *   robotsExcluded?: number, scope?: Object, more?: boolean, limitReached?: boolean, limit?: number,
 *   siteSize?: {pages: number, basis: 'sitemap'|'links', atLeast: boolean},
 *   crawlId?: string, error?: string, code?: string}>} props.crawlUrl
 * @param {(error: Error) => string} props.errorMessage
 * @param {Array<{url: string, title?: string, crawlId?: string}>} props.selected - The
 *   picked pages, each with the crawl that read it
 * @param {(selected: Array<{url: string, title?: string, crawlId?: string}>) => void} props.onSelectedChange
 * @param {(url: string, title?: string) => void} [props.onPreview]
 * @param {Set<string>} [props.existingUrls] - `comparableUrl` forms of the
 *   URLs the project has already.
 * @param {number} [props.remaining=Infinity] - Items the project still takes.
 * @param {number} [props.maxPagesLimit=200] - Most pages a search may list, "Find more"
 *   included (`limits.maxCrawlPages`).
 * @param {boolean} [props.busy=false] - The picked pages are being added.
 * @returns {JSX.Element}
 */
function SiteCrawlPanel({
  url,
  crawlUrl,
  errorMessage,
  selected,
  onSelectedChange,
  onPreview,
  existingUrls,
  remaining = Infinity,
  maxPagesLimit = DEFAULT_PAGE_LIMIT,
  busy = false
}) {
  const { t, i18n } = useTranslation();
  const panelId = useId();
  const [open, setOpen] = useState(selected.length > 0);
  const [depth, setDepth] = useState(DEFAULT_DEPTH);
  const [maxPages, setMaxPages] = useState(DEFAULT_MAX_PAGES);
  const choices = pageChoices(maxPagesLimit);
  // The limit may arrive after the default was taken.
  const wanted = Math.min(maxPages, maxPagesLimit);
  const [samePath, setSamePath] = useState(true);
  const [otherHostDocuments, setOtherHostDocuments] = useState(false);
  const [crawl, setCrawl] = useState(null);
  const [filter, setFilter] = useState('');

  // The list answers for the URL it was found for (adjusted during render).
  const [crawlFor, setCrawlFor] = useState(url);
  if (crawlFor !== url) {
    setCrawlFor(url);
    setCrawl(null);
    setFilter('');
  }

  // Editing the address or closing the dialog ends the search that is running.
  const controllerRef = useRef(null);
  useEffect(() => () => controllerRef.current?.abort(), [url]);

  /**
   * Search for pages: from the start, or (`more`) on from where the last search
   * stopped. One request reads for 25 seconds at most, so a search that has not
   * found as many pages as asked for goes on with further requests, and the list
   * grows with each.
   */
  const run = async ({ more = false } = {}) => {
    const start = url.trim();
    if (!start || crawl?.loading) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const { signal } = controller;
    const publish = next =>
      setCrawl(current => (current?.controller === controller ? { ...next, controller } : current));
    let found = more ? { ...crawl, moreError: null } : { url: start };
    setCrawl({ ...found, loading: true, controller });
    let added = 0;
    for (;;) {
      let outcome;
      try {
        outcome = await crawlUrl(
          start,
          found.crawlId
            ? { continueFrom: found.crawlId, maxPages: wanted - added }
            : { maxPages: wanted, maxDepth: depth, samePath, otherHostDocuments },
          { signal }
        );
      } catch (err) {
        outcome = { ok: false, error: errorMessage(err) };
      }
      if (signal.aborted) break;
      if (!outcome.ok) {
        // What was found stays; a search that expired cannot be continued.
        found = found.ok
          ? {
              ...found,
              moreError: outcome.error,
              more: outcome.code !== 'CRAWL_EXPIRED' && found.more
            }
          : { ...outcome, url: start, failed: true };
        break;
      }
      found = withFoundPages(found, outcome);
      const count = outcome.pages?.length || 0;
      added += count;
      // The first search ends with the links it followed; "Find more" also goes on
      // to the pages only the website's sitemap names.
      const goesOn = found.more && (more || outcome.truncated);
      if (count === 0 || added >= wanted || !goesOn) break;
      publish({ ...found, loading: true });
    }
    publish({ ...found, loading: false });
  };

  const stop = () => {
    controllerRef.current?.abort();
    setCrawl(current => current && { ...current, loading: false });
  };

  const pages = useMemo(() => (crawl?.ok ? crawl.pages || [] : []), [crawl]);
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return pages;
    return pages.filter(
      page =>
        page.url.toLowerCase().includes(needle) || (page.title || '').toLowerCase().includes(needle)
    );
  }, [pages, filter]);
  const selectedUrls = new Set(selected.map(page => page.url));
  const isExisting = page => Boolean(existingUrls?.has(comparableUrl(page.url)));
  const existingCount = pages.filter(isExisting).length;
  const selectable = visible.filter(page => !isExisting(page));
  const room = Math.max(0, remaining - selected.length);
  const full = room === 0;

  // A picked page names the crawl that read it: the server stores that read
  // instead of fetching the page again.
  const pickOf = page => ({
    url: page.url,
    title: page.title,
    ...(page.crawlId ? { crawlId: page.crawlId } : {})
  });
  const toggle = page => {
    onSelectedChange(
      selectedUrls.has(page.url)
        ? selected.filter(entry => entry.url !== page.url)
        : [...selected, pickOf(page)]
    );
  };
  // Ticks the shown pages in list order, as many as the project takes.
  const selectAllVisible = () => {
    const added = selectable
      .filter(page => !selectedUrls.has(page.url))
      .slice(0, room)
      .map(pickOf);
    onSelectedChange([...selected, ...added]);
  };
  const clearVisible = () => {
    const shown = new Set(visible.map(page => page.url));
    onSelectedChange(selected.filter(entry => !shown.has(entry.url)));
  };

  const formatCount = count => count.toLocaleString(i18n?.language || undefined);
  // What a screen reader announces: the status region exists before its text
  // changes, so the change is read out.
  let status = '';
  if (crawl?.loading) {
    status =
      pages.length > 0
        ? t('projects.addItem.crawlingFound', {
            count: pages.length,
            found: formatCount(pages.length),
            defaultValue_one: 'Finding pages... {{found}} found so far',
            defaultValue_other: 'Finding pages... {{found}} found so far'
          })
        : t('projects.addItem.crawling', 'Finding pages...');
  } else if (crawl?.ok) {
    status = t('projects.addItem.crawlSummary', '{{selected}} of {{total}} pages selected', {
      selected: formatCount(selected.length),
      total: formatCount(pages.length)
    });
    if (existingCount > 0) {
      status += ` · ${t('projects.addItem.crawlExisting', {
        count: existingCount,
        defaultValue_one: '{{count}} already added',
        defaultValue_other: '{{count}} already added'
      })}`;
    }
    if (Number.isFinite(remaining)) {
      status += ` · ${t('projects.addItem.crawlRoom', {
        count: room,
        defaultValue_one: '{{count}} more fits into the project',
        defaultValue_other: '{{count}} more fit into the project'
      })}`;
    }
  }

  // How large the searched part of the website is, while there is more of it.
  const unfinished = crawl?.ok && (crawl.more || crawl.limitReached);
  let sizeText = '';
  if (unfinished && crawl.siteSize) {
    const counts = {
      found: formatCount(crawl.listed ?? pages.length),
      total: formatCount(crawl.siteSize.pages)
    };
    sizeText = crawl.siteSize.atLeast
      ? t(
          'projects.addItem.crawlSizeAtLeast',
          '{{found}} of at least {{total}} pages found.',
          counts
        )
      : t('projects.addItem.crawlSize', '{{found}} of about {{total}} pages found.', counts);
  }

  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700">
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        aria-controls={panelId}
        className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700/50 rounded-lg"
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size="sm" />
        {t('projects.addItem.crawlTitle', 'Find more pages of this website')}
        {!open && selected.length > 0 && (
          <span className="ml-auto text-xs font-normal text-gray-600 dark:text-gray-400">
            {t('projects.addItem.crawlPicked', {
              count: selected.length,
              defaultValue_one: '{{count}} page ticked',
              defaultValue_other: '{{count}} pages ticked'
            })}
          </span>
        )}
      </button>

      <div id={panelId} hidden={!open} className="px-3 pb-3 space-y-3">
        <p className={`${HINT_CLASS} mt-0`}>
          {t(
            'projects.addItem.crawlHint',
            'Follows the links of the page above that stay on the same website and lists the pages found. Tick the pages to add: each becomes its own item. Pages the website excludes in its robots.txt are left out.'
          )}
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor={`${panelId}-depth`} className={LABEL_CLASS}>
              {t('projects.addItem.crawlDepth', 'Link depth')}
            </label>
            <select
              id={`${panelId}-depth`}
              value={depth}
              onChange={e => setDepth(Number(e.target.value))}
              className={INPUT_CLASS}
            >
              {DEPTH_CHOICES.map(choice => (
                <option key={choice} value={choice}>
                  {choice}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${panelId}-pages`} className={LABEL_CLASS}>
              {t('projects.addItem.crawlMaxPages', 'At most')}
            </label>
            <select
              id={`${panelId}-pages`}
              value={wanted}
              onChange={e => setMaxPages(Number(e.target.value))}
              className={INPUT_CLASS}
            >
              {choices.map(choice => (
                <option key={choice} value={choice}>
                  {t('projects.addItem.crawlPagesOption', {
                    count: choice,
                    defaultValue_one: '{{count}} page',
                    defaultValue_other: '{{count}} pages'
                  })}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 pb-2">
            <input
              type="checkbox"
              checked={samePath}
              onChange={e => setSamePath(e.target.checked)}
              className="h-4 w-4 text-indigo-600 border-gray-300 rounded-sm focus:ring-indigo-500"
            />
            {t('projects.addItem.crawlSamePath', 'Stay in this part of the website')}
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 pb-2">
            <input
              type="checkbox"
              checked={otherHostDocuments}
              onChange={e => setOtherHostDocuments(e.target.checked)}
              className="h-4 w-4 text-indigo-600 border-gray-300 rounded-sm focus:ring-indigo-500"
            />
            {t('projects.addItem.crawlOtherHosts', 'Include files on other websites')}
          </label>
          <button
            type="button"
            onClick={() => void run()}
            disabled={!url.trim() || crawl?.loading || busy}
            className={`${SECONDARY_BUTTON} ml-auto inline-flex items-center gap-1.5`}
          >
            {crawl?.loading && <Icon name="arrow-path" size="sm" className="animate-spin" />}
            {crawl?.loading
              ? t('projects.addItem.crawling', 'Finding pages...')
              : t('projects.addItem.crawl', 'Find pages')}
          </button>
        </div>

        {crawl?.ok && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={filter}
              onChange={e => setFilter(e.target.value)}
              placeholder={t('projects.addItem.crawlFilter', 'Filter pages')}
              aria-label={t('projects.addItem.crawlFilter', 'Filter pages')}
              className={`${INPUT_CLASS} flex-1 min-w-[10rem] py-1.5 text-sm`}
            />
            <button
              type="button"
              onClick={selectAllVisible}
              disabled={selectable.length === 0 || full || busy}
              className={SECONDARY_BUTTON}
            >
              {t('projects.addItem.crawlSelectAll', 'Select all')}
            </button>
            <button
              type="button"
              onClick={clearVisible}
              disabled={selected.length === 0 || busy}
              className={SECONDARY_BUTTON}
            >
              {t('projects.addItem.crawlSelectNone', 'Select none')}
            </button>
          </div>
        )}

        {(crawl?.loading || unfinished) && (
          <div className="flex flex-wrap items-center gap-3 rounded-md bg-subtle px-3 py-2">
            <p className="flex-1 min-w-[12rem] text-sm text-fg">
              {sizeText && <span className="font-medium">{sizeText} </span>}
              {!crawl.loading &&
                crawl.limitReached &&
                t(
                  'projects.addItem.crawlLimit',
                  'A search lists at most {{limit}} pages; an administrator can raise this. For the rest, start from a deeper address.',
                  { limit: formatCount(crawl.limit ?? maxPagesLimit) }
                )}
              {crawl.loading &&
                !sizeText &&
                t(
                  'projects.addItem.crawlPatience',
                  'Large websites take a while. You can stop at any time and keep what was found.'
                )}
            </p>
            {crawl.loading ? (
              <button type="button" onClick={stop} className={SECONDARY_BUTTON}>
                {t('projects.addItem.crawlStop', 'Stop')}
              </button>
            ) : (
              crawl.more && (
                <button
                  type="button"
                  onClick={() => void run({ more: true })}
                  disabled={busy}
                  className={SECONDARY_BUTTON}
                >
                  {t('projects.addItem.crawlMore', 'Find more')}
                </button>
              )
            )}
          </div>
        )}

        {(crawl?.failed || crawl?.moreError) && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {crawl.failed
              ? t('projects.addItem.crawlFailed', 'The website cannot be read: {{error}}', {
                  error: crawl.error || ''
                })
              : t('projects.addItem.crawlMoreFailed', 'The search could not go on: {{error}}', {
                  error: crawl.moreError
                })}
          </p>
        )}

        <p
          role="status"
          className="text-xs text-gray-600 dark:text-gray-400"
          data-testid="crawl-status"
        >
          {status}
        </p>

        {crawl?.ok && (
          <>
            {(crawl.scope || crawl.truncated || crawl.blocked || crawl.robotsExcluded > 0) && (
              <p className="text-xs text-gray-600 dark:text-gray-400">
                {crawl.scope &&
                  t('projects.addItem.crawlScope', 'Searched {{scope}}', {
                    scope: scopeLabel(crawl.scope)
                  })}
                {crawl.robotsExcluded > 0 &&
                  ` ${t('projects.addItem.crawlRobots', {
                    count: crawl.robotsExcluded,
                    defaultValue_one:
                      '{{count}} link was left out because the website excludes it in its robots.txt.',
                    defaultValue_other:
                      '{{count}} links were left out because the website excludes them in its robots.txt.'
                  })}`}
                {crawl.blocked &&
                  ` ${t(
                    'projects.addItem.crawlBlocked',
                    '{{host}} blocks automated access, so the search stopped there. Add the pages you need by their address instead.',
                    { host: crawl.blocked.host }
                  )}`}
                {crawl.truncated &&
                  !crawl.blocked &&
                  !crawl.loading &&
                  !unfinished &&
                  ` ${t(
                    'projects.addItem.crawlTruncated',
                    'The search stopped at its limit; raise it or start from a deeper address to find more.'
                  )}`}
              </p>
            )}
            {full && Number.isFinite(remaining) && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {t(
                  'projects.addItem.crawlFull',
                  'The project takes no more pages. Untick some, or remove items from the project first.'
                )}
              </p>
            )}
            <CheckableList
              testId="crawl-results"
              emptyText={t('projects.addItem.crawlNoPages', 'No pages found.')}
              rows={visible.map(page => {
                const existing = isExisting(page);
                const checked = existing || selectedUrls.has(page.url);
                const label = page.title || page.url;
                return {
                  key: page.url,
                  checked,
                  muted: existing,
                  disabled: existing || busy || (full && !checked),
                  onToggle: () => toggle(page),
                  content: (
                    <>
                      <span className="block truncate text-gray-900 dark:text-gray-100">
                        {label}
                      </span>
                      {page.title && (
                        <span className="block truncate text-xs text-gray-600 dark:text-gray-400">
                          {page.url}
                        </span>
                      )}
                    </>
                  ),
                  status: existing
                    ? t('projects.addItem.crawlAlready', 'Already added')
                    : undefined,
                  badge: page.type === 'document' && (
                    <span className="text-xs text-gray-600 dark:text-gray-400">
                      {t('projects.addItem.crawlDocument', 'File')}
                    </span>
                  ),
                  action: onPreview && (
                    <button
                      type="button"
                      onClick={() => onPreview(page.url, page.title)}
                      title={t('projects.addItem.preview', 'Preview')}
                      aria-label={t('projects.addItem.previewPage', 'Preview {{title}}', {
                        title: label
                      })}
                      className="p-1 rounded text-gray-600 dark:text-gray-300 hover:text-indigo-600 hover:bg-gray-100 dark:hover:bg-gray-700"
                    >
                      <Icon name="eye" size="sm" />
                    </button>
                  )
                };
              })}
            />
          </>
        )}
      </div>
    </div>
  );
}

export default SiteCrawlPanel;
