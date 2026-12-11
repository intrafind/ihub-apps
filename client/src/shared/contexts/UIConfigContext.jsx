// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createContext, useState, useContext, useEffect, useCallback } from 'react';
import { fetchUIConfig, invalidateUIConfigCache } from '../../api';
import { buildPath, buildAssetUrl } from '../../utils/runtimeBasePath';
import useThemeStyles from '../theme/useThemeStyles';
import { applyLookFromUiConfig } from '../../utils/look';
import { cacheErrorPagesConfig } from '../../utils/errorPagesCache';
import { applyFamilyPatterns, useFamilyPatterns } from '../hooks/useFamilyPatterns';

// Default header color as a fallback if config is not loaded
const FALLBACK_COLOR = '#4f46e5'; // indigo-600

// Consolidated context for UI configuration and header color
const UIConfigContext = createContext({
  uiConfig: null,
  isLoading: true,
  error: null,
  headerColor: FALLBACK_COLOR,
  setHeaderColor: () => {},
  resetHeaderColor: () => {},
  refreshUIConfig: () => {}
});

export function UIConfigProvider({ children }) {
  const [uiConfig, setUiConfig] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  // Header color state (moved from HeaderColorContext)
  const [headerColor, setHeaderColor] = useState(FALLBACK_COLOR);
  const [defaultHeaderColor, setDefaultHeaderColor] = useState(FALLBACK_COLOR);

  // Fetch UI config function.
  //
  // `refresh` is what an admin save needs: API responses are cached in memory
  // for 30 minutes, so a plain refetch was answered from that cache and every
  // consumer of this context — the sidebar's app shortcuts, the "/" redirect —
  // kept the configuration it had until a full page reload. Dropping the entry
  // first sends the request to the server and repopulates the cache with the
  // saved configuration.
  const loadUiConfig = useCallback(async ({ refresh = false } = {}) => {
    try {
      // A refresh keeps the current config on screen while it runs: flipping
      // `isLoading` would swap live UI (language selector, "/" redirect) for a
      // loading state we already have an answer for.
      if (!refresh) setIsLoading(true);
      if (refresh) invalidateUIConfigCache();
      // Using the exported fetchUIConfig function that uses apiClient
      const data = await fetchUIConfig();
      setUiConfig(data);
      setError(null);
    } catch (error) {
      console.error('Error fetching UI configuration:', error);
      setError('Failed to load UI configuration');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const refreshUIConfig = useCallback(() => loadUiConfig({ refresh: true }), [loadUiConfig]);

  // Initial UI config fetch
  useEffect(() => {
    loadUiConfig();
  }, [loadUiConfig]);

  // Cache error-page messages so the context-less generic ErrorBoundary
  // (mounted above this provider) can still render admin-configured text.
  // Guard on null so a not-yet-loaded config doesn't wipe a prior snapshot.
  useEffect(() => {
    if (uiConfig === null) return;
    cacheErrorPagesConfig(uiConfig.errorPages);
  }, [uiConfig]);

  // Set header color based on UI config
  useEffect(() => {
    if (uiConfig?.header?.defaultColor) {
      setDefaultHeaderColor(uiConfig.header.defaultColor);
      // Only set the header color if it hasn't been changed already
      if (headerColor === FALLBACK_COLOR) {
        setHeaderColor(uiConfig.header.defaultColor);
      }
    }
  }, [uiConfig, headerColor]);

  // Register or unregister service worker based on PWA config
  useEffect(() => {
    if (uiConfig === null) return;

    if (uiConfig?.pwa?.enabled) {
      import('../../services/swRegistration')
        .then(({ registerServiceWorker }) => registerServiceWorker())
        .catch(error => console.warn('Service worker registration failed:', error));
    } else {
      import('../../services/swRegistration')
        .then(({ unregisterServiceWorker }) => unregisterServiceWorker())
        .catch(error => console.warn('Service worker unregistration failed:', error));
    }
  }, [uiConfig?.pwa?.enabled]);

  // Inject PWA head tags (manifest link + theme-color) for dev and production
  useEffect(() => {
    if (uiConfig === null) return;

    if (uiConfig?.pwa?.enabled) {
      // Manifest link
      let manifest = document.getElementById('pwa-manifest-link');
      if (!manifest) {
        manifest = document.createElement('link');
        manifest.id = 'pwa-manifest-link';
        manifest.rel = 'manifest';
        manifest.href = buildPath('/manifest.json');
        document.head.appendChild(manifest);
      }

      // Theme color meta
      let themeColor = document.getElementById('pwa-theme-color');
      if (!themeColor) {
        themeColor = document.createElement('meta');
        themeColor.id = 'pwa-theme-color';
        themeColor.name = 'theme-color';
        document.head.appendChild(themeColor);
      }
      themeColor.content = uiConfig.pwa.themeColor || '#4f46e5';
    } else {
      document.getElementById('pwa-manifest-link')?.remove();
      document.getElementById('pwa-theme-color')?.remove();
    }

    return () => {
      document.getElementById('pwa-manifest-link')?.remove();
      document.getElementById('pwa-theme-color')?.remove();
    };
  }, [uiConfig?.pwa?.enabled, uiConfig?.pwa?.themeColor]);

  // Inject configured favicon into the document head
  useEffect(() => {
    const favicon = uiConfig?.header?.favicon;
    if (!favicon) return;

    let link = document.querySelector('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = buildAssetUrl(favicon);
  }, [uiConfig?.header?.favicon]);

  // Customer theme: /api/theme.css, then the admin's custom CSS, both at the
  // end of <head> so they come after the app CSS (shared/theme/useThemeStyles.js).
  useThemeStyles(uiConfig);

  // The look (IntraFind or Classic) the server resolved: <html data-look>,
  // cached as `ih-look` for the pre-paint script of the next visit (utils/look.js).
  const configLoaded = uiConfig !== null;
  const look = uiConfig?.look;
  useEffect(() => {
    if (!configLoaded) return;
    applyLookFromUiConfig({ look });
  }, [configLoaded, look]);

  // The iAssistant patterns (features.intrafindLook): <html data-patterns="family">,
  // which the CSS-only pattern rules key on (shared/hooks/useFamilyPatterns.js).
  const familyPatterns = useFamilyPatterns();
  useEffect(() => {
    applyFamilyPatterns(familyPatterns);
  }, [familyPatterns]);

  const resetHeaderColor = () => {
    setHeaderColor(defaultHeaderColor);
  };

  return (
    <UIConfigContext.Provider
      value={{
        uiConfig,
        isLoading,
        error,
        headerColor,
        setHeaderColor,
        resetHeaderColor,
        refreshUIConfig
      }}
    >
      {children}
    </UIConfigContext.Provider>
  );
}

/**
 * Hook to access UI configuration context.
 * Provides UI customization settings, header color management, and branding options.
 * @returns {Object} UI config context value
 * @returns {Object|null} returns.uiConfig - The UI configuration object
 * @returns {boolean} returns.isLoading - Whether config is still loading
 * @returns {string|null} returns.error - Error message if loading failed
 * @returns {string} returns.headerColor - Current header color (hex)
 * @returns {Function} returns.setHeaderColor - Function to change header color
 * @returns {Function} returns.resetHeaderColor - Function to reset header to default
 * @returns {Function} returns.refreshUIConfig - Function to reload UI configuration
 */
export function useUIConfig() {
  return useContext(UIConfigContext);
}

export default UIConfigContext;
