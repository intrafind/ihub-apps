// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Entry of the npm package `@intrafind/ihub-app`: registers `<ihub-app>` for
 * a host page that embeds iHub and talks to an iHub server elsewhere:
 *
 *   import '@intrafind/ihub-app';
 *   <ihub-app api-base="https://ihub.example.com"></ihub-app>
 *
 * This module imports nothing of the app itself: the app's API client and
 * i18n start requests as soon as they are loaded, so the app is imported only
 * after `api-base` has set where those requests go (prepareElement).
 */
import { defineIhubAppElement, showElementError } from '../IhubAppElement';
import { getHttpBaseUrl } from '../utils/httpUrl';
import { setApiBaseUrlOverride } from '../utils/runtimeBasePath';
import { setElementEmbed } from '../utils/elementEmbed';

/** The iHub server of this page, from the first element's `api-base`. */
let serverUrl;

/**
 * Reads `api-base` before the app loads: the absolute http(s) address of the
 * iHub server, with its base path if it has one (`https://host/ihub`). The
 * address is page-wide (API client, i18n and sign-in are shared by all
 * elements of a page): the first element's wins, and an element that names
 * another one gets a warning.
 *
 * @param {HTMLElement} element
 * @returns {boolean} whether the app may load
 */
export function prepareElement(element) {
  const url = getHttpBaseUrl(element.getAttribute('api-base'));
  if (!url) {
    const message =
      'iHub cannot start: the api-base attribute must be the address of an iHub server, ' +
      'e.g. <ihub-app api-base="https://ihub.example.com">.';
    // Without the value: it may contain credentials (`https://user:password@…`).
    console.error(`<ihub-app>: ${message}`);
    showElementError(element, message);
    return false;
  }
  if (serverUrl === undefined) {
    serverUrl = url;
    setElementEmbed();
    setApiBaseUrlOverride(url);
  } else if (url !== serverUrl) {
    console.warn(
      `<ihub-app>: this page already uses the iHub server ${serverUrl}; api-base="${url}" is ignored.`
    );
  }
  return true;
}

defineIhubAppElement({
  prepare: prepareElement,
  load: () => import('./embedApp.jsx').then(module => module.startEmbeddedApp())
});
