// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// App (through mountApp) before App.css, as in index.jsx.
import { mountApp } from '../mountApp';
import '../App.css';
import './embed.css';
import { bootstrapApp } from '../bootstrap';
import { fetchUIConfig } from '../api';
import { loadEmbeddedTheme } from '../shared/theme/loadThemeStylesheet';
import { buildAssetUrl, getApiBaseUrlOverride } from '../utils/runtimeBasePath';
import { setPackageAssets } from '../utils/packageAssets';
import { startAuthGate } from './authGate';
import { createPackageAssets } from './packageAssets';
import { routeFromPathAttribute } from './route';
import { applyModeAttribute } from './mode';

let started;

/**
 * Starts the app for `<ihub-app api-base>` in a host page, once per page
 * (embed/index.js has set the API address before this module was loaded).
 *
 * @returns {Promise<(element: HTMLElement) => () => void>} mounts the app into
 *   an element and returns its unmount
 */
export function startEmbeddedApp() {
  started ??= (async () => {
    // Fonts, icons, logos and the voice-mode files are part of the host's
    // build (packageAssets.js); only uploads come from the iHub server.
    setPackageAssets(createPackageAssets());
    // What index.html links on iHub's own page: the Inter font (from the
    // package) and the theme stylesheet, Lato and look (loadEmbeddedTheme).
    linkStylesheet('ih-inter-css', buildAssetUrl('/fonts/Inter Web/inter.css'));
    void loadEmbeddedTheme(fetchUIConfig);
    await bootstrapApp();
    return mountEmbeddedApp;
  })();
  return started;
}

function linkStylesheet(id, href) {
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = href;
  document.head.append(link);
}

function mountEmbeddedApp(element) {
  // `path` opens that page of the app, like the path of an iframe's URL: the
  // host decides where the app starts, each time it mounts it.
  const route = routeFromPathAttribute(element.getAttribute('path'));
  if (route) {
    window.history.replaceState(window.history.state, '', `#${route}`);
  }
  // `mode` sets the colour scheme, also each time the app mounts.
  applyModeAttribute(element.getAttribute('mode'));
  // The sign-in (auth gate) covers the element, not the host page.
  startAuthGate(element, getApiBaseUrlOverride());
  const container = document.createElement('div');
  container.className = 'ihub-app-root';
  element.append(container);
  // Hash routes: the page's path belongs to the host. Dialogs and menus render
  // into the element, where the package's scoped CSS applies.
  const unmount = mountApp(container, { router: 'hash', portalContainer: element });
  return () => {
    unmount();
    container.remove();
  };
}
