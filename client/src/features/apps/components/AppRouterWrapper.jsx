// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { lazy, Suspense, useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { fetchAppDetails } from '../../../api';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { useTranslation } from 'react-i18next';
import AppChat from '../pages/AppChat';
import RedirectApp from '../pages/RedirectApp';
import IframeApp from '../pages/IframeApp';
import { PersonalAppUnavailable } from './PersonalAppNotice';
import RetiredAppPage from './RetiredAppPage';
import NotFound from '../../../pages/error/NotFound';

// Loaded only when a redaction app opens: most installs never show one.
const RedactionApp = lazy(() => import('../../redaction/pages/RedactionApp'));
const TranslationApp = lazy(() => import('../../translation/TranslationApp'));
const AccessibilityRepairApp = lazy(
  () => import('../../accessibility-repair/AccessibilityRepairApp')
);
const IFinderSearchPage = lazy(() => import('../../ifinder-search/IFinderSearchPage'));

/**
 * AppRouterWrapper component
 * Routes to the appropriate component based on the app type
 */
function AppRouterWrapper() {
  const { appId } = useParams();
  const { t } = useTranslation();
  const [app, setApp] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notFound, setNotFound] = useState(false);

  // Not again when `t` changes (the translations arrive after the first render):
  // the spinner would replace a chat somebody is already typing in.
  useEffect(() => {
    const loadApp = async () => {
      try {
        setLoading(true);
        setError(null);
        setNotFound(false);
        const appData = await fetchAppDetails(appId);
        setApp(appData);
      } catch (err) {
        // An unknown app (or one the caller may not see) is a wrong URL: the
        // 404 page fits it, a Retry button cannot help.
        if (err?.status === 404) {
          setNotFound(true);
          return;
        }
        console.error('Error loading app:', err);
        setError({ message: err.message });
      } finally {
        setLoading(false);
      }
    };

    if (appId) {
      void loadApp();
    }
  }, [appId]);

  if (loading) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center">
        <LoadingSpinner message={t('app.loading')} />
      </div>
    );
  }

  if (notFound) return <NotFound />;

  if (error) {
    return (
      <div className="text-center py-12">
        <div className="text-red-500 mb-4">{error.message || t('app.error')}</div>
        <button
          className="bg-indigo-600 text-white px-4 py-2 rounded-sm hover:bg-indigo-700"
          onClick={() => window.location.reload()}
        >
          {t('app.retry')}
        </button>
      </div>
    );
  }

  if (!app) {
    return (
      <div className="text-center py-12">
        <div className="text-red-500 mb-4">{t('pages.notFound.title')}</div>
      </div>
    );
  }

  // A personal app the caller may see but not chat with. The server says which
  // case it is; nothing is derived from the ID.
  if (app.ownership === 'user') {
    if (app.state === 'retired') {
      // Published, and this person may use the company app: point there.
      return <RetiredAppPage app={app} />;
    }
    if (app.permissions?.canUse !== true) return <PersonalAppUnavailable app={app} />;
  }

  // Route to appropriate component based on app type
  const appType = app.type || 'chat'; // Default to chat for backward compatibility

  switch (appType) {
    case 'redirect':
      return <RedirectApp app={app} />;
    case 'iframe':
      return <IframeApp app={app} />;
    case 'redaction':
      return (
        <Suspense fallback={<LoadingSpinner message={t('common.loading')} />}>
          <RedactionApp app={app} />
        </Suspense>
      );
    case 'translation':
      return (
        <Suspense fallback={<LoadingSpinner />}>
          <TranslationApp app={app} />
        </Suspense>
      );
    case 'accessibility-repair':
      return (
        <Suspense fallback={<LoadingSpinner />}>
          <AccessibilityRepairApp app={app} />
        </Suspense>
      );
    case 'document-search':
      return (
        <Suspense fallback={<LoadingSpinner message={t('ifinderSearch.loading')} />}>
          <IFinderSearchPage app={app} />
        </Suspense>
      );
    case 'chat':
    default:
      // Render the existing AppChat component for chat type
      // Pass the app data as a prop to avoid re-fetching
      return <AppChat preloadedApp={app} />;
  }
}

export default AppRouterWrapper;
