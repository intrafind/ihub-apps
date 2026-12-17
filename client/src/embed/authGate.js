// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import gateCss from '../auth-gate/auth-gate.css?inline';
import gateI18nSource from '../auth-gate/i18n.js?raw';
import gateSource from '../auth-gate/auth-gate.js?raw';
import { getPackageAssetUrl } from '../utils/packageAssets';

const ROOT_ID = 'auth-gate-root';

/** The gate's root, once started. It keeps its content (form or hidden) when it moves. */
let gateRoot = null;

/**
 * Runs iHub's sign-in, the auth gate (src/auth-gate/), inside `<ihub-app>`.
 * On iHub's own page, vite-plugin-auth-gate.js inlines the same script and CSS
 * into index.html. The gate exists once per page: its root is placed in the
 * first element, and in a later element if that one was removed.
 *
 * Local and LDAP sign-in work through the API (the session cookie of the iHub
 * server). Sign-in that navigates the page (OIDC, Windows) is not supported
 * from a host page.
 *
 * @param {HTMLElement} element - The `<ihub-app>` to show the gate in
 * @param {string} serverUrl - Absolute address of the iHub server
 */
export function startAuthGate(element, serverUrl) {
  if (gateRoot) {
    // The element that held it was removed: the sign-in form, or the hidden
    // root of a finished sign-in, moves to this one.
    if (!gateRoot.isConnected) {
      element.prepend(gateRoot);
      window.__authGate?.recheck();
    }
    return;
  }
  gateRoot = document.createElement('div');
  gateRoot.id = ROOT_ID;
  element.prepend(gateRoot);

  const style = document.createElement('style');
  style.id = 'auth-gate-styles';
  style.textContent = gateCss;
  document.head.append(style);

  window.__IHUB_SERVER_URL__ = serverUrl;
  // The gate's logo is one of the package's files (packageAssets.js).
  window.__IHUB_PACKAGE_ASSET_URL__ = getPackageAssetUrl;
  window.__AUTH_GATE_ELEMENT__ = true;
  // A classic script, as in index.html: i18n.js declares the global the gate
  // reads (__authGateI18n).
  const script = document.createElement('script');
  script.id = 'auth-gate-script';
  script.textContent = `${gateI18nSource}\n${gateSource}`;
  document.head.append(script);
}
