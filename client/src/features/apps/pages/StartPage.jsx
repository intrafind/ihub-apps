// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { useUIConfig } from '../../../shared/contexts/UIConfigContext';
import Icon from '../../../shared/components/Icon';
import useApps from '../../../shared/hooks/useApps';
import useChats, { useChatPersistence } from '../../../shared/hooks/useChats';
import useFavorites from '../../../shared/hooks/useFavorites';
import IHubLogo from '../../../shared/components/IHubLogo';
import AppCard from '../../../shared/components/AppCard';
import StarterCard from '../../../shared/components/StarterCard';
import { isUserApp } from '../components/UserAppBadge';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { localizeUiText } from '../../../utils/translationRefs';
import { rankAppShortcuts, readAppShortcutConfig } from '../../../utils/appShortcuts';
import { getRecentAppIds } from '../../../utils/recentApps';
import { pickDefaultChatApp } from '../../../utils/homePage';
import { useTranslation } from 'react-i18next';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { buildAssetUrl } from '../../../utils/runtimeBasePath';
import AppChatStarter from '../../chat/components/AppChatStarter';
import { buildStartPageGreeting } from '../../../utils/startPageGreeting';
import { pendingDocumentQuery, readPendingDocument } from '../utils/pendingDocument';

export default function StartPage() {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.language;
  const { user } = useAuth();
  const { uiConfig, resetHeaderColor } = useUIConfig();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const { apps, loading: appsLoading, error: appsError } = useApps();
  // Durable chats — inert (no request, empty list) when the capability is off
  // or the viewer cannot own chats.
  const chatsEnabled = useChatPersistence();
  const { chats, loading: chatsLoading } = useChats();
  const {
    favorites: favoriteAppIds,
    isFavorite,
    toggleFavorite
  } = useFavorites('ihub_favorite_apps');

  // Leaving an app for "/" must not keep that app's colour on the classic header.
  useEffect(() => {
    resetHeaderColor();
  }, [resetHeaderColor]);

  // Admins can hide the start-page chat input entirely.
  const showDefaultApp = uiConfig?.startPage?.showDefaultApp !== false;

  // Time-based greeting with the viewer's name, unless the admin turned the
  // name off or configured a heading of their own (startPage.title).
  const greeting = useMemo(
    () =>
      buildStartPageGreeting({
        startPage: uiConfig?.startPage,
        user,
        language: currentLanguage,
        t
      }),
    [uiConfig?.startPage, user, currentLanguage, t]
  );

  const subtitle =
    getLocalizedContent(uiConfig?.startPage?.subtitle, currentLanguage) ||
    t('startPage.subtitle', 'How can I help you today?');

  // How many apps the grid shows, which ones lead it and how the rest rank —
  // all admin-configured under UI Customization → Start Page.
  const { mode, featuredAppIds, startPageCount } = useMemo(
    () => readAppShortcutConfig(uiConfig),
    [uiConfig]
  );

  // Read once per visit: re-reading on every render would reshuffle the grid
  // under the user's cursor. Only the `recent` mode needs the list at all.
  const recentAppIds = useMemo(() => (mode === 'recent' ? getRecentAppIds() : []), [mode]);

  // The favourites the order is built from, read once per visit like the recent apps: a star set
  // or cleared here (or in the panel) changes the star, not the place of the card, so a card
  // neither jumps under the cursor nor drops out of the capped list, and the chat input above
  // keeps its app. The next visit ranks by the new favourites.
  const [visitFavoriteAppIds] = useState(() => favoriteAppIds);

  // Favorites first, then the admin's default apps, then the rest by mode.
  const rankedApps = useMemo(
    () =>
      rankAppShortcuts(apps, {
        favoriteAppIds: visitFavoriteAppIds,
        featuredAppIds,
        mode,
        recentAppIds,
        currentLanguage
      }),
    [apps, visitFavoriteAppIds, featuredAppIds, mode, recentAppIds, currentLanguage]
  );

  // Default app: admin-configured via uiConfig.startPage.defaultAppId; when it
  // is unset or not accessible to this user, the top-ranked chat app. Shared
  // with the panel's "New chat" button so both open the same app (the panel
  // follows a star at once, this page on its next visit).
  const defaultApp = useMemo(
    () => pickDefaultChatApp(apps, visitFavoriteAppIds, uiConfig),
    [apps, visitFavoriteAppIds, uiConfig]
  );

  // Featured apps: the top of the shared ranking, capped by the admin's count.
  const featuredApps = useMemo(
    () => rankedApps.slice(0, startPageCount),
    [rankedApps, startPageCount]
  );

  // The optional "Search with iFinder" card (`ui.json` `startPage.searchCard`); only an
  // absolute http(s) URL counts.
  const searchCard = /^https?:\/\//i.test(uiConfig?.startPage?.searchCard?.url || '')
    ? uiConfig.startPage.searchCard
    : null;

  // The five most recent stored chats. `GET /api/chats` returns the stored
  // document only, so the app's colour and icon are joined from the apps list
  // this page already has.
  const recentChats = useMemo(() => {
    if (!chatsEnabled) return [];
    return chats.slice(0, 5).map(chat => {
      const app = apps.find(a => a.id === chat.appId);
      return {
        id: chat.id,
        appId: chat.appId,
        title: chat.title,
        appColor: app?.color || '#4f46e5',
        appIcon: app?.icon || 'chat'
      };
    });
  }, [chatsEnabled, chats, apps]);

  // A document waiting for an app (`/start?documentId=…&source=…`): the chat input here belongs to
  // the default app and cannot carry it, so hand over to the app picker, which can.
  const pendingDocument = useMemo(() => readPendingDocument(searchParams), [searchParams]);

  const logoSrc = uiConfig?.header?.logo?.url ? buildAssetUrl(uiConfig.header.logo.url) : null;
  const logoAlt =
    localizeUiText(uiConfig?.header?.logo?.alt, currentLanguage, t) ||
    t('product.nameShort', 'iHub');

  if (pendingDocument) {
    return <Navigate to={`/apps?${pendingDocumentQuery(pendingDocument)}`} replace />;
  }

  return (
    <div className="min-h-full flex flex-col items-center justify-center gap-8 px-6 py-12">
      <div className="w-full max-w-2xl">
        {/* Logo + greeting */}
        <div className="flex flex-col items-center text-center mb-8">
          {logoSrc ? (
            <img src={logoSrc} alt={logoAlt} className="w-12 h-12 object-contain mb-4" />
          ) : (
            <div className="mb-4">
              <IHubLogo size={46} />
            </div>
          )}
          <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 tracking-tight mb-2">
            {greeting}
          </h1>
          <p className="text-base text-gray-500 dark:text-gray-400">{subtitle}</p>
        </div>

        {/* Default chat input — renders the real app input (uploads, prompts,
            placeholder, input mode, tools) and starts the chat on submit. */}
        {showDefaultApp && defaultApp && (
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-6 h-6 rounded-md flex items-center justify-center text-white text-xs flex-none"
                  style={{ backgroundColor: defaultApp.color || '#4f46e5' }}
                >
                  <Icon name={defaultApp.icon} size="sm" className="w-3.5 h-3.5" />
                </span>
                <span className="text-sm font-medium text-gray-500 dark:text-gray-400 truncate">
                  {getLocalizedContent(defaultApp.name, currentLanguage)}
                </span>
              </div>
              <button
                onClick={() => navigate(`/apps/${defaultApp.id}`)}
                className="text-sm text-indigo-600 dark:text-indigo-400 font-medium hover:underline flex-none"
              >
                {t('startPage.openApp', 'Open full app')} →
              </button>
            </div>

            {/* Keyed by the app: should the default app still change (the apps list reloaded),
                a draft never goes to an app other than the one shown above it. */}
            <AppChatStarter key={defaultApp.id} app={defaultApp} pickProjects />
          </div>
        )}

        {appsLoading && !defaultApp && (
          <div className="flex justify-center mb-8">
            <LoadingSpinner message={t('app.loading')} />
          </div>
        )}

        {!appsLoading && apps.length === 0 && (
          <p role="status" className="text-center text-sm text-gray-500 dark:text-gray-400 mb-8">
            {appsError
              ? t('startPage.appsUnavailable', 'Apps could not be loaded. Please try again later.')
              : // Admins customise this text under UI Customization → Error Pages.
                getLocalizedContent(uiConfig?.errorPages?.noApps?.message, currentLanguage) ||
                t('startPage.noApps', 'No apps are available for your account yet.')}
          </p>
        )}
      </div>

      {/* Starter cards: Apps, Recent chats and, when configured, Search with iFinder.
          Two columns once their container is 850 px wide. */}
      {(featuredApps.length > 0 || chatsEnabled || searchCard) && (
        <div className="@container w-full max-w-5xl">
          <div className="grid grid-cols-1 gap-4 @[850px]:grid-cols-2">
            {featuredApps.length > 0 && (
              <StarterCard
                icon="table-cells"
                title={t('startPage.cards.apps.title', 'Apps')}
                help={t('startPage.cards.apps.help', 'Your favourite and featured apps.')}
                footer={{ to: '/apps', label: t('startPage.browseAllApps', 'Browse all apps') }}
                testId="starter-card-apps"
              >
                <ul className="grid gap-2">
                  {featuredApps.map(app => (
                    <li key={app.id}>
                      <AppCard
                        app={app}
                        language={currentLanguage}
                        // An app offered to the viewer opens where the offer is answered.
                        to={
                          isUserApp(app) && app.permissions?.canAcceptOffer === true
                            ? `/apps/${encodeURIComponent(app.id)}/edit`
                            : `/apps/${app.id}`
                        }
                        isFavorite={isFavorite(app.id)}
                        onToggleFavorite={(_event, appId) => toggleFavorite(appId)}
                      />
                    </li>
                  ))}
                </ul>
              </StarterCard>
            )}

            {chatsEnabled && (
              <StarterCard
                icon="chat-bubble-left-right"
                title={t('startPage.cards.recent.title', 'Recent chats')}
                footer={{ to: '/chats', label: t('startPage.cards.recent.allChats', 'All chats') }}
                testId="starter-card-recent"
              >
                {recentChats.length === 0 ? (
                  <p className="text-sm text-fg-muted">
                    {chatsLoading
                      ? t('sidebar.loadingChats', 'Loading…')
                      : t('sidebar.noChats', 'No chats yet')}
                  </p>
                ) : (
                  <ul className="grid gap-1">
                    {recentChats.map(chat => (
                      <li key={chat.id}>
                        <Link
                          to={chat.appId ? `/apps/${chat.appId}/c/${chat.id}` : '/chats'}
                          className="flex items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-fg-secondary hover:bg-subtle"
                        >
                          <span
                            className="w-6 h-6 rounded-md flex items-center justify-center flex-none text-white"
                            style={{ backgroundColor: chat.appColor }}
                            aria-hidden="true"
                          >
                            <Icon name={chat.appIcon} size="sm" className="w-3.5 h-3.5" />
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {chat.title || t('chatHistory.untitled', 'Untitled chat')}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </StarterCard>
            )}

            {searchCard && (
              <StarterCard
                icon="magnifying-glass"
                title={t('startPage.cards.search.title', 'Search with iFinder')}
                footer={{
                  href: searchCard.url,
                  label: t('startPage.cards.search.open', 'Open iFinder Search')
                }}
                testId="starter-card-search"
              >
                <p className="text-sm text-fg-secondary">
                  {getLocalizedContent(searchCard.description, currentLanguage) ||
                    t(
                      'startPage.cards.search.description',
                      'Find documents, people and answers across your organisation.'
                    )}
                </p>
              </StarterCard>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
