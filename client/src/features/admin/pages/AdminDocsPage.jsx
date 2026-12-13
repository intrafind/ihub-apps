// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom';
import { ArrowLeftIcon, ArrowRightIcon, Bars3BottomLeftIcon } from '@heroicons/react/24/outline';
import { ChevronRightIcon } from '@heroicons/react/20/solid';
import './AdminDocsPage.css';
import { renderMarkdown } from '../../../config/marked.config';
import { useCodeBlockInteractions } from '../../../hooks/useCodeBlockInteractions';
import { useMermaidRenderer } from '../../../hooks/useMermaidRenderer';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import DocsDrawer from '../components/docs/DocsDrawer';
import DocsNav from '../components/docs/DocsNav';
import DocsOutline from '../components/docs/DocsOutline';
import DocsSearch from '../components/docs/DocsSearch';
import { ADMIN_DOCS_SOURCE, DocsSourceContext } from '../components/docs/docsSource';
import { decodeFragment, handleDocsLinkClick, rewriteDocsHtml } from '../utils/docsLinks';
import { highlightDocsCode } from '../utils/docsHighlight';
import {
  docsRoute as docsRouteIn,
  flattenDocsPages,
  groupDocsSections,
  locateDocsPage
} from '../utils/docsToc';

/**
 * A documentation viewer: the documentation that ships with this build (`docs/*.md`), rendered
 * from Markdown as a docs site: a sticky header with the breadcrumb and the search, the contents
 * from `SUMMARY.md` on the left (a drawer on small screens), the page in a reading column with
 * previous/next, and "On this page" on wide screens. Links between pages stay inside the viewer.
 * The URL is the page's path (`/admin/docs/integrations.md#migrations`), so a link, a bookmark or a
 * reload lands on the same heading.
 *
 * The `source` decides what it shows and where: Admin → Documentation (every page, links to
 * release notes and admin pages) or Help (the user pages only). The element with the source's
 * `scrollerId` is the only scroller: the header and both side columns stick inside it, and the
 * page scrolls it to the top, to the heading in the URL, or back to where the reader was on
 * Back/Forward.
 */

const getScroller = id => document.getElementById(id);

/** How long a landing is held in place while images and diagrams load, unless the reader scrolls. */
const LANDING_HOLD_MS = 5000;
/** Admin routes a page's `adminPage` front-matter may link to. */
const ADMIN_ROUTE_RE = /^\/admin(\/[\w-]+)*\/?$/;

function Breadcrumb({ trail, t, home, title, docsRoute }) {
  return (
    <nav aria-label={t('admin.docs.breadcrumb', 'Breadcrumb')} className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1 text-sm text-gray-500 dark:text-gray-400">
        <li className="shrink-0">
          <Link
            to={docsRoute(home)}
            className="font-medium text-gray-900 hover:text-indigo-600 dark:text-gray-100 dark:hover:text-indigo-400"
          >
            {title}
          </Link>
        </li>
        {trail.map((crumb, index) => (
          <li key={`${crumb.title}-${index}`} className="flex min-w-0 items-center gap-1">
            <ChevronRightIcon className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
            {crumb.path ? (
              <Link
                to={docsRoute(crumb.path)}
                className="truncate hover:text-gray-900 dark:hover:text-gray-100"
              >
                {crumb.title}
              </Link>
            ) : (
              <span className="truncate">{crumb.title}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function PagerLink({ page, direction, t, docsRoute }) {
  const next = direction === 'next';
  return (
    <Link
      to={docsRoute(page.path)}
      rel={next ? 'next' : 'prev'}
      className={`group flex flex-1 flex-col rounded-lg border border-gray-200 px-4 py-3 transition-colors hover:border-indigo-300 hover:bg-indigo-50/40 dark:border-gray-800 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/30 ${
        next ? 'items-end text-right' : 'items-start'
      }`}
    >
      <span className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
        {!next && <ArrowLeftIcon className="h-3.5 w-3.5" aria-hidden="true" />}
        {next ? t('admin.docs.next', 'Next') : t('admin.docs.previous', 'Previous')}
        {next && <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />}
      </span>
      <span className="mt-0.5 text-sm font-medium text-gray-900 group-hover:text-indigo-700 dark:text-gray-100 dark:group-hover:text-indigo-300">
        {page.title}
      </span>
    </Link>
  );
}

/** The docs home below the introduction: one card per section with its first pages. */
function SectionCards({ sections, t, docsRoute }) {
  const titled = sections.filter(section => section.title && section.items.length > 0);
  if (titled.length === 0) return null;
  return (
    <section aria-labelledby="docs-browse" className="mt-12">
      <h2
        id="docs-browse"
        className="mb-4 text-lg font-semibold tracking-tight text-gray-900 dark:text-gray-100"
      >
        {t('admin.docs.browse', 'Browse the documentation')}
      </h2>
      <ul className="grid gap-4 sm:grid-cols-2">
        {titled.map(section => {
          const pages = flattenDocsPages([section]);
          const shown = pages.slice(0, 4);
          return (
            <li
              key={section.id}
              className="rounded-lg border border-gray-200 p-4 dark:border-gray-800"
            >
              <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                {pages[0] ? (
                  <Link
                    to={docsRoute(pages[0].path)}
                    className="hover:text-indigo-700 dark:hover:text-indigo-300"
                  >
                    {section.title}
                  </Link>
                ) : (
                  section.title
                )}
              </h3>
              <ul className="mt-2 space-y-1">
                {shown.map(page => (
                  <li key={page.path}>
                    <Link
                      to={docsRoute(page.path)}
                      className="text-sm text-gray-600 hover:text-indigo-700 dark:text-gray-400 dark:hover:text-indigo-300"
                    >
                      {page.title}
                    </Link>
                  </li>
                ))}
              </ul>
              {pages.length > shown.length && (
                <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                  {t('admin.docs.morePages', '+{{count}} more', {
                    count: pages.length - shown.length
                  })}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * @param {{ source: import('../components/docs/docsSource').DocsSource, title: string, backHomeLabel: string,
 *   showSectionCards?: boolean, searchLabel?: string, searchPlaceholder?: string }} props
 */
export function DocsViewer({
  searchLabel,
  searchPlaceholder,
  source,
  title: viewerTitle,
  backHomeLabel,
  showSectionCards = true
}) {
  const { t } = useTranslation();
  const HOME_PAGE = source.homePage;
  const { scrollerId } = source;
  const docsRoute = (path, anchor) => docsRouteIn(path, anchor, source.routeBase);
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const location = useLocation();
  const params = useParams();
  // React Router already decodes the splat; decoding it again throws on a literal `%`.
  const currentPath = params['*'] || HOME_PAGE;
  const articleRef = useRef(null);
  const titleRef = useRef(null);
  const scrollPositionsRef = useRef(new Map());
  const firstPageShownRef = useRef(false);
  useCodeBlockInteractions();

  const [toc, setToc] = useState(null);
  const [page, setPage] = useState(null);
  const [pageError, setPageError] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);

  // The navigation, once.
  useEffect(() => {
    let active = true;
    source
      .loadToc()
      .then(response => {
        if (active) setToc(response.data || { toc: [], unlisted: [] });
      })
      .catch(() => {
        if (active) setToc({ toc: [], unlisted: [] });
      });
    return () => {
      active = false;
    };
  }, [source]);

  // The page in the URL. The previous page stays on screen until the next one has arrived, so a
  // click does not flash a spinner and collapse the scroll height.
  useEffect(() => {
    let active = true;
    setPageError('');
    source
      .loadPage(currentPath)
      .then(response => {
        if (active) setPage(response.data);
      })
      .catch(err => {
        if (!active) return;
        setPage(null);
        setPageError(
          err?.response?.status === 404 || err?.status === 404
            ? t('admin.docs.notFound', 'This documentation page does not exist in this version.')
            : err.message || t('admin.docs.loadError', 'Failed to load the documentation page')
        );
      });
    return () => {
      active = false;
    };
  }, [currentPath, t, source]);

  // Close the drawer whenever the page changes.
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname, location.hash]);

  const sections = useMemo(() => groupDocsSections(toc?.toc), [toc]);
  const pages = useMemo(() => flattenDocsPages(sections), [sections]);
  const { entry, previous, next } = useMemo(
    () => locateDocsPage(pages, currentPath),
    [pages, currentPath]
  );

  // A viewer limited to some pages (Help) shows links to any other page as text.
  const linkablePages = useMemo(
    () => (source.adminLinks ? null : new Set(pages.map(entry => entry.path))),
    [source.adminLinks, pages]
  );

  const pageReady = page && page.path === currentPath;
  const html = useMemo(
    () =>
      page
        ? renderMarkdown(page.markdown, {
            t,
            // The documentation ships with iHub.
            trusted: true,
            breaks: false,
            transformHtml: rendered =>
              rewriteDocsHtml(rendered, page.path, {
                headingIds: true,
                docsComponents: true,
                dropLeadingH1: true,
                anchorLabel: t('admin.docs.linkToSection', 'Link to this section'),
                tableLabel: t('admin.docs.tableLabel', 'Table'),
                routeBase: source.routeBase,
                assetBase: source.assetBase,
                pages: linkablePages
              })
          })
        : '',
    [page, t, source, linkablePages]
  );

  useMermaidRenderer({ t });

  useEffect(() => {
    if (html && articleRef.current) highlightDocsCode(articleRef.current).catch(() => {});
  }, [html]);

  // Remember where the admin was reading, per history entry, for Back/Forward. Positions are only
  // recorded while the entry's page is on screen: the admin layout resets the scroller when the
  // path changes, and that reset must not overwrite the position of the entry being left.
  const entryKeyRef = useRef(location.key);
  const entryLandedRef = useRef(false);
  /** Re-applies the current landing (remembered position or heading) while the page settles. */
  const landingRef = useRef(null);
  useEffect(() => {
    const scroller = getScroller(scrollerId);
    if (!scroller) return undefined;
    const onScroll = () => {
      if (entryLandedRef.current)
        scrollPositionsRef.current.set(entryKeyRef.current, scroller.scrollTop);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [scrollerId]);

  // Leaving a history entry: keep its position. Layout effects of this page run before the
  // admin layout's reset (a passive effect of the parent), so the position is still intact.
  useLayoutEffect(() => {
    if (entryKeyRef.current === location.key) return;
    const scroller = getScroller(scrollerId);
    if (scroller && entryLandedRef.current) {
      scrollPositionsRef.current.set(entryKeyRef.current, scroller.scrollTop);
    }
    entryKeyRef.current = location.key;
    entryLandedRef.current = false;
  }, [location.key, scrollerId]);

  // Land on the heading in the URL, on the remembered position (Back/Forward), or at the top.
  // Runs before paint so the new page never shows at the old position.
  useLayoutEffect(() => {
    if (!pageReady || !html) return;
    const scroller = getScroller(scrollerId);
    if (!scroller) return;
    const id = location.hash ? decodeFragment(location.hash.slice(1)) : '';
    const target = id ? document.getElementById(id) : null;
    const remembered = scrollPositionsRef.current.get(location.key);
    let land = null;
    if (navigationType === 'POP' && remembered !== undefined) {
      land = () => {
        scroller.scrollTop = remembered;
      };
    } else if (target && typeof target.scrollIntoView === 'function') {
      // Headings carry a scroll margin for the sticky header.
      land = () => target.scrollIntoView({ block: 'start' });
    } else {
      scroller.scrollTop = 0;
    }
    land?.();
    landingRef.current = land;
    entryLandedRef.current = true;
    // Move focus to the new page for keyboard and screen-reader users, except on first load.
    if (firstPageShownRef.current && !id) titleRef.current?.focus({ preventScroll: true });
    firstPageShownRef.current = true;
  }, [pageReady, html, location.key, location.hash, navigationType, scrollerId]);

  // Images, diagrams and highlighted code finish after the landing and push the content down, so
  // a remembered position or a heading would end up above where the admin was reading. Keep the
  // landing in place while the article grows, until the admin scrolls or it has settled.
  useEffect(() => {
    const article = articleRef.current;
    const scroller = getScroller(scrollerId);
    if (!landingRef.current || !article || !scroller || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(() => landingRef.current?.());
    const release = () => {
      landingRef.current = null;
      observer.disconnect();
    };
    const userEvents = ['wheel', 'touchstart', 'pointerdown'];
    userEvents.forEach(type => scroller.addEventListener(type, release, { passive: true }));
    window.addEventListener('keydown', release);
    const timer = setTimeout(release, LANDING_HOLD_MS);
    observer.observe(article);
    return () => {
      observer.disconnect();
      userEvents.forEach(type => scroller.removeEventListener(type, release));
      window.removeEventListener('keydown', release);
      clearTimeout(timer);
    };
  }, [pageReady, html, location.key, location.hash, navigationType, scrollerId]);

  useEffect(() => {
    if (page?.title) {
      document.title = `${page.title} · ${viewerTitle}`;
    }
  }, [page, viewerTitle]);

  const trail = [
    ...(entry?.section?.title ? [{ title: entry.section.title, path: null }] : []),
    ...(entry?.ancestors || []).filter(ancestor => ancestor.path !== HOME_PAGE)
  ];
  const isHome = currentPath === HOME_PAGE;
  const title = page?.title || entry?.title || '';
  const description = page?.description || entry?.description || '';
  const adminPage =
    source.adminLinks && typeof page?.adminPage === 'string' && ADMIN_ROUTE_RE.test(page.adminPage)
      ? page.adminPage
      : null;

  return (
    <DocsSourceContext value={source}>
      <div className="min-h-full bg-white dark:bg-gray-900">
        {/* Docs header: sticks to the top of the admin scroller. */}
        <div className="sticky top-0 z-20 border-b border-gray-200 bg-white/90 backdrop-blur-sm dark:border-gray-800 dark:bg-gray-900/90">
          <div className="flex h-14 items-center gap-3 px-4 sm:px-6">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="-ml-1.5 inline-flex items-center gap-1.5 rounded-md p-1.5 text-sm text-gray-600 hover:bg-gray-100 lg:hidden dark:text-gray-300 dark:hover:bg-gray-800"
              aria-haspopup="dialog"
              aria-expanded={drawerOpen}
            >
              <Bars3BottomLeftIcon className="h-5 w-5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">
                {t('admin.docs.contentsShort', 'Contents')}
              </span>
            </button>
            <div className="hidden min-w-0 flex-1 sm:block">
              <Breadcrumb
                trail={isHome ? [] : [...trail, { title, path: null }]}
                t={t}
                home={HOME_PAGE}
                title={viewerTitle}
                docsRoute={docsRoute}
              />
            </div>
            <div className="ml-auto w-full max-w-xs sm:w-72">
              <DocsSearch label={searchLabel} placeholder={searchPlaceholder} />
            </div>
          </div>
        </div>

        <div className="lg:grid lg:grid-cols-[17rem_minmax(0,1fr)] xl:grid-cols-[17rem_minmax(0,1fr)_14rem]">
          {/* Contents: full height of the scroller below the header, its own scroll. */}
          <aside className="hidden border-r border-gray-200 lg:block dark:border-gray-800">
            <div className="sticky top-14 h-[calc(100dvh-3.5rem)] overflow-y-auto overscroll-contain px-4 py-6">
              {toc ? (
                <DocsNav sections={sections} current={currentPath} />
              ) : (
                <LoadingSpinner message={t('admin.docs.loading', 'Loading documentation...')} />
              )}
            </div>
          </aside>

          <div className="min-w-0 px-4 py-8 sm:px-8 lg:px-12">
            <div className="mx-auto max-w-[46rem]">
              {pageError ? (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400"
                >
                  {pageError}{' '}
                  <Link to={docsRoute(HOME_PAGE)} className="underline">
                    {backHomeLabel}
                  </Link>
                </div>
              ) : !page ? (
                <LoadingSpinner message={t('admin.docs.loadingPage', 'Loading page...')} />
              ) : (
                <>
                  <header className="mb-8">
                    {!isHome && trail.length > 0 && (
                      <p className="mb-2 text-sm font-medium text-indigo-600 dark:text-indigo-400">
                        {trail[0].title}
                      </p>
                    )}
                    <h1
                      ref={titleRef}
                      tabIndex={-1}
                      className="text-3xl font-bold tracking-tight text-gray-900 focus:outline-hidden sm:text-4xl dark:text-white"
                    >
                      {title}
                    </h1>
                    {description && (
                      <p className="mt-3 text-lg leading-relaxed text-gray-600 dark:text-gray-400">
                        {description}
                      </p>
                    )}
                    {adminPage && (
                      <Link
                        to={adminPage}
                        className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
                      >
                        {t('admin.docs.openSettings', 'Open in admin')}
                        <ArrowRightIcon className="h-4 w-4" aria-hidden="true" />
                      </Link>
                    )}
                  </header>

                  {/* Documentation links navigate within the admin UI. */}
                  {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */}
                  <article
                    ref={articleRef}
                    className="docs-prose prose prose-gray max-w-none dark:prose-invert prose-headings:font-semibold prose-headings:tracking-tight prose-headings:text-gray-900 dark:prose-headings:text-white prose-h2:text-2xl prose-h3:text-lg prose-p:leading-7"
                    onClick={event => handleDocsLinkClick(event, navigate)}
                    // Sanitized by renderMarkdown (DOMPurify).
                    dangerouslySetInnerHTML={{ __html: html }}
                  />

                  {isHome && showSectionCards && (
                    <SectionCards sections={sections} t={t} docsRoute={docsRoute} />
                  )}

                  {(previous || next) && (
                    <nav
                      aria-label={t('admin.docs.pagination', 'Previous and next page')}
                      className="mt-16 flex flex-col gap-3 border-t border-gray-200 pt-6 sm:flex-row dark:border-gray-800"
                    >
                      {previous ? (
                        <PagerLink
                          page={previous}
                          direction="previous"
                          t={t}
                          docsRoute={docsRoute}
                        />
                      ) : (
                        <span className="flex-1" />
                      )}
                      {next ? (
                        <PagerLink page={next} direction="next" t={t} docsRoute={docsRoute} />
                      ) : (
                        <span className="flex-1" />
                      )}
                    </nav>
                  )}
                </>
              )}
            </div>
          </div>

          <aside className="hidden xl:block">
            <div className="sticky top-14 max-h-[calc(100dvh-3.5rem)] overflow-y-auto px-4 py-8">
              {pageReady && (
                <DocsOutline
                  articleRef={articleRef}
                  scrollerId={source.scrollerId}
                  path={currentPath}
                  html={html}
                />
              )}
            </div>
          </aside>
        </div>

        <DocsDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          label={t('admin.docs.contents', 'Documentation contents')}
          title={t('admin.docs.contentsShort', 'Contents')}
        >
          <DocsNav sections={sections} current={currentPath} />
        </DocsDrawer>
      </div>
    </DocsSourceContext>
  );
}

/**
 * Admin → Documentation: every page, inside the admin area. Links to release notes open What's
 * New, and a page's `adminPage` front-matter adds an "Open in admin" button. The admin layout's
 * `<main>` (`admin-main-content`) is the scroller. Help (`/help`) shows the user pages of the same
 * documentation with the same viewer.
 */
function AdminDocsPage() {
  const { t } = useTranslation();
  return (
    <DocsViewer
      source={ADMIN_DOCS_SOURCE}
      title={t('admin.docs.title', 'Documentation')}
      backHomeLabel={t('admin.docs.backHome', 'Go to the documentation start page')}
    />
  );
}

export default AdminDocsPage;
