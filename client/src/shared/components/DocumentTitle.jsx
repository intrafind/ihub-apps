// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { useUIConfig } from '../contexts/UIConfigContext';
import { getLocalizedContent } from '../../utils/localizeContent';
import { resolveTranslationRefs } from '../../utils/translationRefs';
import { fetchAppDetails } from '../../api';
import { useUserAppsConfig } from '../hooks/useUserApps';
import { useAgentsAvailable } from '../../features/agents/hooks/useAgentsAvailable';
import { getScreenTitle, subscribeScreenTitle } from '../utils/screenTitle';

/**
 * DocumentTitle component manages the browser tab title dynamically
 * based on UI configuration, current language, and current page/app.
 *
 * It is the only writer of `document.title`. A page names its current screen
 * through `shared/utils/screenTitle`; the name goes in front
 * ("<screen> | Admin | <platform>") and stays there when the title is rebuilt.
 */
function DocumentTitle() {
  const { i18n, t } = useTranslation();
  const { uiConfig, isLoading } = useUIConfig();
  const location = useLocation();
  const currentLanguage = i18n.language || 'en';
  const [currentApp, setCurrentApp] = useState(null);
  const screenTitle = useSyncExternalStore(subscribeScreenTitle, getScreenTitle);

  // With agents on, `/workflows` lists them too.
  const agentsAvailable = useAgentsAvailable();

  // Check if we're on an app page and extract appId manually
  const isAppPage = location.pathname.startsWith('/apps/');
  const appId = isAppPage ? location.pathname.split('/apps/')[1]?.split('/')[0] : null;

  // `/apps/new` is the create page of personal apps for people who may create one, and the
  // chat of an app with the ID `new` for everyone else. Nothing is asked while the feature is off.
  const userApps = useUserAppsConfig({ enabled: appId === 'new' });
  const isCreatePage =
    appId === 'new' &&
    (userApps.loading || (userApps.enabled && userApps.config?.canCreate === true));

  // Fetch app details when we're on an app page
  useEffect(() => {
    if (isAppPage && appId && !isCreatePage) {
      fetchAppDetails(appId)
        .then(appData => {
          setCurrentApp(appData);
        })
        .catch(() => {
          setCurrentApp(null);
        });
    } else {
      setCurrentApp(null);
    }
  }, [isAppPage, appId, isCreatePage]);

  useEffect(() => {
    // Don't update title if UI config is still loading
    if (isLoading) {
      console.log('📍 DocumentTitle: Skipping update, UI config still loading');
      return;
    }

    // Get platform name from config
    let platformName = t('product.name', 'iHub Apps'); // Default fallback
    if (uiConfig?.title) {
      // The shipped title is `$t(product.name)`: a reference to the product name.
      const localizedTitle = resolveTranslationRefs(
        getLocalizedContent(uiConfig.title, currentLanguage),
        t
      ).trim();
      if (localizedTitle) {
        platformName = localizedTitle;
      }
    }

    // Route-to-title mapping for cleaner route detection
    const routeTitleMap = {
      '/admin': 'documentTitle.admin',
      '/settings': 'documentTitle.settings',
      '/workflows': 'documentTitle.workflows',
      '/agents': 'documentTitle.agents',
      '/prompts': 'documentTitle.prompts',
      '/chats': 'documentTitle.chats',
      '/scheduled': 'documentTitle.tasks',
      '/projects': 'documentTitle.projects',
      '/investigations': 'documentTitle.investigations'
    };

    // Determine page-specific prefix based on route
    let pagePrefix = '';
    const pathname = location.pathname;

    // Check route mappings ("/apps" is the apps browser; "/apps/:id" is an app page)
    const matchedRoute = Object.keys(routeTitleMap).find(route => pathname.startsWith(route));
    if (pathname === '/apps') {
      pagePrefix = t('documentTitle.apps', 'Apps');
    } else if (pathname === '/workflows' && agentsAvailable) {
      pagePrefix = t('documentTitle.agentsAndWorkflows', 'Agents and workflows');
    } else if (matchedRoute) {
      const translationKey = routeTitleMap[matchedRoute];
      const defaultValue = translationKey.split('.')[1]; // Extract default from key
      pagePrefix = t(translationKey, defaultValue.charAt(0).toUpperCase() + defaultValue.slice(1));
    } else if (isAppPage && currentApp) {
      // App-specific page
      const appName = getLocalizedContent(currentApp.name, currentLanguage) || currentApp.id;
      pagePrefix = appName;
    }

    // Construct final title
    const title = [screenTitle, pagePrefix, platformName].filter(Boolean).join(' | ');

    document.title = title;
  }, [
    uiConfig,
    currentLanguage,
    isAppPage,
    currentApp,
    isLoading,
    location.pathname,
    t,
    screenTitle,
    agentsAvailable
  ]);

  // This component doesn't render anything visible
  return null;
}

export default DocumentTitle;
