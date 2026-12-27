// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useMemo, useEffect, useCallback } from 'react';
import { Link, useLocation, Outlet, useSearchParams } from 'react-router-dom';
import { useUIConfig } from '../contexts/UIConfigContext';
import LanguageSelector from './LanguageSelector';
import DarkModeToggle from './DarkModeToggle';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../utils/localizeContent';
import { localizeUiText, resolveTranslationRefs } from '../../utils/translationRefs';
import DisclaimerPopup from './DisclaimerPopup';
import SmartSearch from './SmartSearch';
import ScheduledTaskNotifier from '../../features/tasks/components/ScheduledTaskNotifier';
import NotificationBell from '../../features/notifications/components/NotificationBell';
import NotificationToasts from '../../features/notifications/components/NotificationToasts';
import MaintenanceBanner from '../../features/notifications/components/MaintenanceBanner';
import { useNotificationsAvailable } from '../../features/notifications/hooks/useNotifications';
import { updateSettingsFromUrl, saveIntegrationSettings } from '../../utils/integrationSettings';
import Icon from './Icon';
import UserAuthMenu from '../../features/auth/components/UserAuthMenu';
import { useAuth } from '../contexts/AuthContext.jsx';
import useFeatureFlags from '../hooks/useFeatureFlags';
import { pathnameStartsWith, pathnameEquals, isActivePath } from '../../utils/pathUtils';
import { isTeamsEnvironment } from '../../utils/teamsEnvironment';
import { useEmbeddedHostKind } from '../../features/office/contexts/EmbeddedHostContext';
import { buildAssetUrl } from '../../utils/runtimeBasePath';
import { useOAuthCallbackCleanup } from '../hooks/useOAuthCallbackCleanup';
import { canAccessLink as canAccessLinkShared, FEATURE_ROUTES } from '../../utils/pageAccess';
import AppSidebar from './AppSidebar';
import IHubLogo from './IHubLogo';
import BrandTitle from './BrandTitle';
import SkipLink from './SkipLink';
import { AnnouncerProvider } from '../announce/AnnouncerProvider';
import { ToastProvider } from './ToastHost';

/**
 * The application shell that wraps every routed page via `<Outlet />`.
 *
 * Renders one of three layouts depending on the route and host: the sidebar
 * layout (`AppSidebar` plus an independently scrolling content pane) for app
 * and standard pages, the admin layout, or the embedded/legacy header layout
 * for Teams, Office and other embeds. It also owns the mobile sidebar drawer,
 * applies integration settings from the URL (header, footer, sidebar,
 * language), and renders the shared footer, disclaimer and smart search.
 *
 * The root is a full-height `overflow-hidden` box (except on the classic
 * `min-h-screen` pages, which scroll the document); only inner regions scroll,
 * so the shell chrome never scrolls away.
 *
 * @returns {JSX.Element} The app shell around the current route's content.
 */
function LayoutShell() {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.language;
  const { headerColor, uiConfig, resetHeaderColor } = useUIConfig();
  // The notification center replaces the toasts of scheduled runs while it is on.
  const notificationsEnabled = useNotificationsAvailable();
  // The tagline may refer to a translation key (`$t(product.tagline)`), so it is resolved here.
  const tagline = uiConfig?.header?.tagline
    ? resolveTranslationRefs(getLocalizedContent(uiConfig.header.tagline, currentLanguage), t)
    : null;
  // The footer text may refer to a translation key (`$t(footer.legal)`), which takes the year.
  const footerYear = { year: new Date().getFullYear() };
  const footerText = uiConfig?.footer?.text
    ? resolveTranslationRefs(
        getLocalizedContent(uiConfig.footer.text, currentLanguage),
        t,
        footerYear
      )
    : t('footer.copyright', '© {{year}} $t(product.name)', footerYear);
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarMobileOpen, setSidebarMobileOpen] = useState(false);
  // Stable callback: AppSidebar's drawer effect depends on it.
  const closeMobileSidebar = useCallback(() => setSidebarMobileOpen(false), []);
  const [searchParams] = useSearchParams();
  const { user, isAuthenticated } = useAuth();
  const featureFlags = useFeatureFlags();

  // Clean up OAuth callback query parameters globally
  useOAuthCallbackCleanup();

  // Map navigation URLs to feature IDs for gating
  const featureRoutes = FEATURE_ROUTES;

  // Update integration settings from URL parameters and retrieve current settings
  const {
    showHeader,
    showFooter,
    language,
    showSidebar: sidebarSetting,
    hostedMode = false
  } = updateSettingsFromUrl(searchParams);

  // Apply language from URL if specified
  useEffect(() => {
    if (language && language !== i18n.language) {
      console.log(`Setting language from URL parameter: ${language}`);
      i18n.changeLanguage(language);
    }
  }, [language, i18n]);

  // An app page is /apps/:appId (and below) — not the apps browser reached as /apps/.
  const isAppPage = useMemo(
    () =>
      pathnameStartsWith(location.pathname, '/apps/') &&
      !pathnameEquals(location.pathname, '/apps/'),
    [location.pathname]
  );
  // A chat with an agent is the same chat page under /agents/:agentId/chats/.
  const isAgentChatPage = /^\/agents\/[^/]+\/chats\/[^/]+\/?$/.test(location.pathname);
  // Help brings its own scroller (sticky contents, search and outline), so it
  // fills the height like an app chat in every layout.
  const isHelpPage =
    pathnameEquals(location.pathname, '/help') || pathnameStartsWith(location.pathname, '/help/');
  // iFinder's search page sizes itself to the window, as on iFinder's own
  // page: with a footer below it, its bottom would be cut off.
  const isSearchPage = pathnameEquals(location.pathname, '/search');
  // The editor of a personal workflow: its steps and its test panel scroll side by side.
  const isWorkflowEditor = /^\/workflows\/mine\/[^/]+\/?$/.test(location.pathname);
  // Pages that fill the shell's height and scroll inside themselves.
  const fillsShell = isAppPage || isAgentChatPage || isHelpPage || isSearchPage || isWorkflowEditor;
  // Pages that bring their own full-height layout and padding; everything
  // else (prompts, CMS pages, workflows, settings) keeps the classic centered
  // container it had under the old header. All of them sit on the shell's
  // white (dark: gray-900) surface, the same as the chat.
  const isFullBleedPage = useMemo(
    () =>
      fillsShell ||
      pathnameEquals(location.pathname, '/') ||
      pathnameEquals(location.pathname, '/start') ||
      pathnameEquals(location.pathname, '/apps') ||
      pathnameEquals(location.pathname, '/apps/') ||
      pathnameStartsWith(location.pathname, '/chats') ||
      pathnameStartsWith(location.pathname, '/scheduled') ||
      pathnameStartsWith(location.pathname, '/projects'),
    [fillsShell, location.pathname]
  );

  // Show the sidebar on all non-admin, non-special pages. Embedded hosts are
  // detected by environment, not by path: Teams keeps its tab URL only on the
  // first screen, and the Nextcloud/Office embeds never use those paths.
  const embeddedHostKind = useEmbeddedHostKind();
  const inTeams = isTeamsEnvironment();
  // Admin routes and the sidebar shell own their scrolling (fixed sidebar +
  // independently scrolling content pane); classic-layout pages scroll the
  // document so the footer ends up after the content (#2289).
  const isAdminRoute = pathnameStartsWith(location.pathname, '/admin');
  // AdminLayout renders its own skip link and <main>; the full-screen workflow
  // editor sits outside it, so the shell has to provide both there.
  const isStandaloneAdminPage = /\/admin\/workflows\/[^/]+\/edit\/?$/.test(location.pathname);
  const adminProvidesOwnMain = isAdminRoute && !isStandaloneAdminPage;
  const isSetupRoute = pathnameStartsWith(location.pathname, '/setup');
  const isLoginRoute = pathnameEquals(location.pathname, '/login');
  const isTeamsRoute = pathnameStartsWith(location.pathname, '/teams');
  const showSidebar =
    !isAdminRoute &&
    !isSetupRoute &&
    !isLoginRoute &&
    !isTeamsRoute &&
    !inTeams &&
    !embeddedHostKind &&
    // respect showHeader=false for embedded contexts; the hosted mode (iHub inside iFinder,
    // `mode=family`) is the exception: the host brings the app bar, iHub keeps its chat panel.
    (showHeader || hostedMode) &&
    sidebarSetting !== false; // respect sidebar=false to disable the left bar
  // In the hosted mode the panel shows no brand and no account controls: the host has them.
  const hostedShell = hostedMode && showSidebar;

  // Store integration settings in localStorage for use by other components
  useEffect(() => {
    saveIntegrationSettings({
      showHeader,
      showFooter,
      showSidebar: sidebarSetting,
      hostedMode,
      language
    });
  }, [showHeader, showFooter, sidebarSetting, hostedMode, language]);

  const headerColorStyle = {
    backgroundColor: headerColor || '#4f46e5',
    transition: 'background-color 0.3s ease'
  };

  const toggleMobileMenu = () => {
    setMobileMenuOpen(!mobileMenuOpen);
  };

  // Close the mobile sidebar drawer whenever the route changes.
  useEffect(() => {
    setSidebarMobileOpen(false);
  }, [location.pathname]);

  const canAccessLink = link => canAccessLinkShared(link, { uiConfig, isAuthenticated, user });

  // Slim footer for content pages (never on the app chat, which needs the
  // full height). On desktop it stays pinned to the bottom of the shell; it
  // is one 36px line there. On mobile the same bar would permanently eat
  // ~57px of a ~660px viewport, so it is rendered inside the scrolling
  // region and scrolls away after the content (matching #2289's intent for
  // the classic layout).
  const slimFooter =
    uiConfig?.footer?.enabled !== false && showFooter && !fillsShell ? (
      <footer className="flex-none border-t border-gray-200 dark:border-gray-800 bg-bg">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-6 py-2.5 text-xs text-fg-muted">
          <span className="truncate">{footerText}</span>
          {uiConfig?.footer?.links && (
            <nav
              aria-label={t('footer.navigation', 'Footer navigation')}
              className="flex flex-wrap items-center gap-x-4 gap-y-1"
            >
              {uiConfig.footer.links
                .filter(link => {
                  const featureId = featureRoutes[link.url];
                  if (featureId && !featureFlags.isEnabled(featureId, true)) return false;
                  return canAccessLink(link);
                })
                .map((link, index) => (
                  <Link
                    key={index}
                    to={link.url}
                    onClick={resetHeaderColor}
                    className="hover:text-fg-secondary-strong transition-colors"
                    target={
                      link.url.startsWith('http') || link.url.startsWith('mailto:')
                        ? '_blank'
                        : undefined
                    }
                    rel={link.url.startsWith('http') ? 'noopener noreferrer' : undefined}
                  >
                    {getLocalizedContent(link.name, currentLanguage)}
                  </Link>
                ))}
            </nav>
          )}
        </div>
      </footer>
    ) : null;

  // `relative` makes the full-height shell a containing block, so an
  // absolutely-positioned descendant (an `sr-only` label or an overlay deep
  // inside a tall, scrolled message) is clipped by the `overflow-hidden` shell
  // instead of resolving against `<html>` and stretching the document — which
  // gave the whole page a scrollbar and let the app chrome scroll away once an
  // answer with sources finished. Harmless on the `min-h-screen` branch, which
  // has no clipping and is meant to scroll the document.
  return (
    <div
      className={`relative flex flex-col w-full bg-bg text-fg transition-colors duration-200 ${showSidebar || isAdminRoute || fillsShell ? 'h-shell overflow-hidden' : 'min-h-screen'}`}
    >
      {!adminProvidesOwnMain && (
        <SkipLink
          targetId="main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:top-2 focus:left-2 focus:p-3 focus:bg-white focus:text-indigo-600 focus:rounded-md focus:shadow-lg focus:underline dark:focus:bg-gray-800 dark:focus:text-indigo-400"
        >
          {t('accessibility.skipToContent', 'Skip to main content')}
        </SkipLink>
      )}
      {/* "Skip to workspace" goes here while the chat's workspace pane is open. */}
      <span id="workspace-skip-link-slot" className="contents" />

      {/* Disclaimer Popup */}
      {uiConfig?.disclaimer && uiConfig.disclaimer.enabled !== false && (
        <DisclaimerPopup disclaimer={uiConfig.disclaimer} currentLanguage={currentLanguage} />
      )}

      {/* Global smart search overlay — not shown on admin routes (admin has its own Cmd+K) */}
      {!isAdminRoute && <SmartSearch />}

      {/* Scheduled runs that finished while the user was away: the notification
          center's toasts when it is on, the old ones of scheduled tasks when not. */}
      {showSidebar && (notificationsEnabled ? <NotificationToasts /> : <ScheduledTaskNotifier />)}

      {/* Sidebar layout (non-admin, non-embedded pages) */}
      {showSidebar ? (
        <div className="flex flex-1 min-h-0 overflow-hidden">
          <AppSidebar
            mobileOpen={sidebarMobileOpen}
            onMobileClose={closeMobileSidebar}
            hosted={hostedShell}
          />
          <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
            {/* Mobile top bar — the only way to reach navigation on small screens */}
            <div className="md:hidden flex items-center gap-2 h-12 px-3 border-b border-gray-200 dark:border-gray-800 bg-bg flex-none">
              <button
                type="button"
                onClick={() => setSidebarMobileOpen(true)}
                aria-label={t('sidebar.openMenu', 'Open navigation')}
                className="p-1.5 -ml-1 rounded-md text-fg-muted-strong hover:bg-sunken-hover"
              >
                <Icon name="menu" size="md" />
              </button>
              {!hostedShell && (
                <Link to="/" onClick={resetHeaderColor} className="flex items-center gap-2 min-w-0">
                  {uiConfig?.header?.logo?.url ? (
                    <img
                      src={buildAssetUrl(uiConfig.header.logo.url)}
                      alt={
                        localizeUiText(uiConfig.header.logo.alt, currentLanguage, t) ||
                        t('product.name', 'iHub Apps')
                      }
                      className="h-6 w-6 object-contain flex-none"
                    />
                  ) : (
                    <IHubLogo size={24} />
                  )}
                  <BrandTitle
                    uiConfig={uiConfig}
                    currentLanguage={currentLanguage}
                    className="text-sm truncate"
                  />
                </Link>
              )}
              {notificationsEnabled && (
                <span className="ms-auto">
                  <NotificationBell variant="topbar" />
                </span>
              )}
            </div>
            <main
              id="main-content"
              tabIndex={-1}
              className="flex-1 min-h-0 overflow-y-auto focus:outline-hidden"
            >
              {notificationsEnabled && <MaintenanceBanner />}
              {isFullBleedPage ? (
                <Outlet />
              ) : (
                <div className="container mx-auto px-4 py-6">
                  <Outlet />
                </div>
              )}
              <div className="md:hidden">{slimFooter}</div>
            </main>
            <div className="max-md:hidden flex-none">{slimFooter}</div>
          </div>
        </div>
      ) : isAdminRoute ? (
        /* Admin routes handle their own layout */
        adminProvidesOwnMain ? (
          <div className="flex flex-col flex-1 min-h-0 overflow-hidden w-full">
            {notificationsEnabled && <MaintenanceBanner />}
            <Outlet />
          </div>
        ) : (
          <main
            id="main-content"
            tabIndex={-1}
            className="flex flex-col flex-1 min-h-0 overflow-hidden w-full focus:outline-hidden"
          >
            {notificationsEnabled && <MaintenanceBanner />}
            <Outlet />
          </main>
        )
      ) : (
        /* Embedded / legacy contexts: keep original header + container layout */
        <>
          {showHeader && (
            <header className="text-white sticky top-0 z-10" style={headerColorStyle}>
              <div className="relative flex items-stretch h-16">
                <div className="container mx-auto px-4 flex justify-between items-center">
                  <div className="flex items-center h-full">
                    <Link
                      to="/"
                      onClick={resetHeaderColor}
                      className="flex items-center gap-2.5 py-2"
                    >
                      {uiConfig?.header?.logo?.url && (
                        <img
                          src={buildAssetUrl(uiConfig.header.logo.url)}
                          alt={
                            localizeUiText(uiConfig.header.logo.alt, currentLanguage, t) ||
                            t('product.name', 'iHub Apps')
                          }
                          className="h-7 w-7 shrink-0"
                        />
                      )}
                      <div className="flex flex-col leading-tight">
                        <span className="text-lg tracking-tight">
                          {uiConfig?.header?.titleLight && (
                            <span className="font-light">
                              {localizeUiText(uiConfig.header.titleLight, currentLanguage, t)}
                            </span>
                          )}
                          {uiConfig?.header?.titleBold && (
                            <span className="font-bold">
                              {localizeUiText(uiConfig.header.titleBold, currentLanguage, t)}
                            </span>
                          )}
                          {!uiConfig?.header?.titleLight && !uiConfig?.header?.titleBold && (
                            <span className="font-semibold">
                              {uiConfig?.header?.title
                                ? localizeUiText(uiConfig.header.title, currentLanguage, t)
                                : t('product.name', 'iHub Apps')}
                            </span>
                          )}
                        </span>
                        {tagline && (
                          <span className="text-xs text-white/60 font-normal">{tagline}</span>
                        )}
                      </div>
                    </Link>
                  </div>

                  <nav
                    className="hidden md:flex items-center space-x-6"
                    aria-label={t('common.mainNavigation', 'Main navigation')}
                  >
                    {uiConfig?.header?.links &&
                      uiConfig.header.links
                        .filter(link => {
                          const featureId = featureRoutes[link.url];
                          if (featureId && !featureFlags.isEnabled(featureId, true)) return false;
                          return canAccessLink(link);
                        })
                        .map((link, index) => (
                          <Link
                            key={index}
                            to={link.url}
                            onClick={resetHeaderColor}
                            className={`hover:text-white/80 ${isActivePath(location.pathname, link.url) ? 'underline font-medium' : ''}`}
                            target={link.url.startsWith('http') ? '_blank' : undefined}
                            rel={link.url.startsWith('http') ? 'noopener noreferrer' : undefined}
                          >
                            {getLocalizedContent(link.name, currentLanguage)}
                          </Link>
                        ))}
                  </nav>

                  <div className="flex items-center space-x-2">
                    <DarkModeToggle />
                    {uiConfig?.header?.languageSelector?.enabled !== false && <LanguageSelector />}
                    <UserAuthMenu />
                    <button
                      className="md:hidden text-white"
                      onClick={toggleMobileMenu}
                      aria-label={t('common.toggleMenu', 'Toggle menu')}
                    >
                      <Icon name="menu" size="lg" className="text-white" />
                    </button>
                  </div>
                </div>
              </div>

              {mobileMenuOpen && (
                <div className="md:hidden bg-indigo-800 shadow-lg" style={headerColorStyle}>
                  <nav
                    className="container mx-auto px-4 py-3 flex flex-col"
                    aria-label={t('common.mobileNavigation', 'Mobile navigation')}
                  >
                    {uiConfig?.header?.links &&
                      uiConfig.header.links
                        .filter(link => {
                          const featureId = featureRoutes[link.url];
                          if (featureId && !featureFlags.isEnabled(featureId, true)) return false;
                          return canAccessLink(link);
                        })
                        .map((link, index) => (
                          <Link
                            key={index}
                            to={link.url}
                            className={`block py-2 ${isActivePath(location.pathname, link.url) ? 'font-medium' : ''}`}
                            target={link.url.startsWith('http') ? '_blank' : undefined}
                            rel={link.url.startsWith('http') ? 'noopener noreferrer' : undefined}
                            onClick={() => {
                              setMobileMenuOpen(false);
                              resetHeaderColor();
                            }}
                          >
                            {getLocalizedContent(link.name, currentLanguage)}
                          </Link>
                        ))}
                  </nav>
                </div>
              )}
            </header>
          )}

          {/* App chats fill the remaining height (AppChat is h-full and brings its
              own horizontal padding); other pages scroll inside a padded container. */}
          <main
            id="main-content"
            tabIndex={-1}
            className={`grow w-full min-h-0 focus:outline-hidden ${fillsShell ? 'flex flex-col overflow-hidden' : ''}`}
          >
            {notificationsEnabled && <MaintenanceBanner />}
            <div
              className={`container mx-auto ${fillsShell ? 'flex flex-col flex-1 min-h-0' : 'px-4'}`}
            >
              <Outlet />
            </div>
          </main>

          {uiConfig?.footer?.enabled !== false && showFooter && !fillsShell && (
            <footer className="bg-gray-800 dark:bg-gray-950 text-white py-4">
              <div className="container mx-auto px-4">
                <div className="flex flex-col md:flex-row justify-between items-center">
                  <div className="mb-4 md:mb-0">
                    <p>{footerText}</p>
                  </div>
                  <nav
                    aria-label={t('footer.navigation', 'Footer navigation')}
                    className="flex flex-wrap justify-center gap-4 md:gap-6"
                  >
                    {uiConfig?.footer?.links &&
                      uiConfig.footer.links
                        .filter(link => {
                          const featureId = featureRoutes[link.url];
                          if (featureId && !featureFlags.isEnabled(featureId, true)) return false;
                          return canAccessLink(link);
                        })
                        .map((link, index) => (
                          <Link
                            key={index}
                            to={link.url}
                            onClick={resetHeaderColor}
                            className="hover:text-gray-300"
                            target={
                              link.url.startsWith('http') || link.url.startsWith('mailto:')
                                ? '_blank'
                                : undefined
                            }
                            rel={link.url.startsWith('http') ? 'noopener noreferrer' : undefined}
                          >
                            {getLocalizedContent(link.name, currentLanguage)}
                          </Link>
                        ))}
                  </nav>
                </div>
              </div>
            </footer>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The shell (`LayoutShell`) inside the page's one polite live region
 * (`AnnouncerProvider`, which every part of a page speaks through, e.g. the run
 * activity and the toasts) and its toasts (`ToastProvider`).
 *
 * @returns {JSX.Element}
 */
function Layout() {
  return (
    <AnnouncerProvider>
      <ToastProvider>
        <LayoutShell />
      </ToastProvider>
    </AnnouncerProvider>
  );
}

export default Layout;
