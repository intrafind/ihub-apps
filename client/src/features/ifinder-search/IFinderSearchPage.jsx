// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createIFinderSearchToken, fetchIFinderSearchUi } from '../../api';
import { useViewerKey } from '../../shared/contexts/authContextValue';
import { getLocalizedContent } from '../../utils/localizeContent';
import { useScreenTitle } from '../admin/components/app-create/useScreenTitle';
import { useAnnounce } from '../../shared/announce/AnnouncerProvider';
import { createTokenProvider, setSearchbarStylesActive, startSearchbar } from './searchbarLoader';
import { applySearchPageColors } from './searchPageColors';
import './ifinderSearchHost.css';

/**
 * One token provider for the page load: the bundle keeps the callback it was
 * started with, and a token is good for every visit to the page.
 */
const jwtTokenProvider = createTokenProvider(createIFinderSearchToken);

/**
 * The page of an app of type `document-search`: iFinder's own web UI, the search bar,
 * the results and the iAssistant, inside iHub's shell, so the sidebar stays.
 *
 * The UI is loaded from iFinder at runtime and signed in with iHub's token;
 * see `searchbarLoader.js`. Its elements are added when the page opens and
 * removed when it closes; the bundle itself stays loaded. It keeps its search
 * in the query of the app's address.
 *
 * @param {object} props
 * @param {object} props.app - The app, for the page's name
 */
export default function IFinderSearchPage({ app }) {
  const { t, i18n } = useTranslation();
  const viewerKey = useViewerKey();
  const announce = useAnnounce();
  const scrollRef = useRef(null);
  const [status, setStatus] = useState('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (viewerKey === null) return undefined;
    let cancelled = false;
    fetchIFinderSearchUi()
      .then(settings => {
        // Before the elements render, so the page never flashes iFinder's colours.
        if (!cancelled) applySearchPageColors(settings.colors);
        return startSearchbar(settings, jwtTokenProvider, viewerKey);
      })
      .then(() => {
        if (!cancelled) setStatus('ready');
      })
      .catch(error => {
        if (cancelled) return;
        if (error?.reload) {
          window.location.reload();
          return;
        }
        console.error('iFinder search page:', error);
        setStatus('error');
        announce(t('ifinderSearch.errorTitle', 'The iFinder search could not be loaded'));
      });
    return () => {
      cancelled = true;
    };
  }, [viewerKey, attempt, announce, t]);

  // iHub's colours belong to this page only, and so do iFinder's stylesheets.
  useEffect(() => {
    setSearchbarStylesActive(true);
    return () => {
      setSearchbarStylesActive(false);
      applySearchPageColors(null);
    };
  }, []);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (status !== 'ready' || !scroller) return undefined;
    // The same two elements iFinder's own page holds.
    const appBar = document.createElement('ifs-app-bar');
    appBar.className = 'ifs-layout__app-bar';
    const appMain = document.createElement('ifs-app-main');
    appMain.setAttribute('view', '');
    scroller.append(appBar, appMain);
    return () => {
      scroller.replaceChildren();
    };
  }, [status]);

  const title = getLocalizedContent(app.name, i18n.language);
  useScreenTitle(title);

  return (
    <div className="flex flex-col h-full min-h-0">
      <h1 className="sr-only">{title}</h1>
      {status === 'loading' && (
        <div className="flex flex-1 items-center justify-center gap-3 p-8 text-fg-muted-strong">
          <span
            className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary"
            aria-hidden="true"
          />
          {t('ifinderSearch.loading', 'Loading the iFinder search…')}
        </div>
      )}
      {status === 'error' && (
        <div className="flex flex-1 items-center justify-center p-8">
          <div className="max-w-md text-center">
            <p className="text-base font-medium text-fg">
              {t('ifinderSearch.errorTitle', 'The iFinder search could not be loaded')}
            </p>
            <p className="mt-2 text-sm text-fg-muted-strong">
              {t(
                'ifinderSearch.errorHint',
                'iFinder may be unavailable right now. Try again in a moment. If it keeps failing, contact your administrator.'
              )}
            </p>
            <button
              type="button"
              onClick={() => {
                setStatus('loading');
                setAttempt(value => value + 1);
              }}
              className="mt-4 inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-on-primary hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2"
            >
              {t('ifinderSearch.retry', 'Try again')}
            </button>
          </div>
        </div>
      )}
      {/* iFinder's elements go here; its own styles lay them out. The host
          holds iFinder's fixed bars and panels inside iHub's content area, so
          the sidebar stays (ifinderSearchHost.css); the inner box scrolls. */}
      <div
        className={`ifinder-search-host flex-1 min-h-0 ${status === 'ready' ? '' : 'hidden'}`}
        data-testid="ifinder-search-host"
      >
        <div ref={scrollRef} className="ifinder-search-scroll" />
      </div>
    </div>
  );
}
