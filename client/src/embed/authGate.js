// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import gateCss from '../auth-gate/auth-gate.css?inline';
import gateI18nSource from '../auth-gate/i18n.js?raw';
import gateSource from '../auth-gate/auth-gate.js?raw';
import { getPackageAssetUrl } from '../utils/packageAssets';

const ROOT_ID = 'auth-gate-root';

let started = false;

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
  if (!document.getElementById(ROOT_ID)) {
    const root = document.createElement('div');
    root.id = ROOT_ID;
    // A gate that has already decided only needs an empty, hidden root; it
    // shows it again when the session ends (window.__authGate.show).
    if (started) root.classList.add('ag-hidden');
    element.prepend(root);
  }
  if (started) return;
  started = true;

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
