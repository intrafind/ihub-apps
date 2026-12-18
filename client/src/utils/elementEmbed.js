// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Element embed: the app runs as `<ihub-app api-base="…">` inside another
 * application's page (the npm package, `src/embed/index.js`), not on a page the
 * iHub server delivered. Not to be confused with embed mode (`embedMode.js`),
 * which is iHub's own page inside a host's iframe.
 *
 * In an element embed, the page and its URL belong to the host: the app routes
 * in the hash, has no deployment base path and never navigates the page.
 *
 * Kept free of imports, so the package entry can set it before any other
 * module of the app is loaded.
 */
let elementEmbed = false;

/** Marks this page as one that embeds the app as `<ihub-app api-base>`. */
export function setElementEmbed() {
  elementEmbed = true;
}

/** @returns {boolean} whether the app is embedded as an element in a host page */
export function isElementEmbed() {
  return elementEmbed;
}

/**
 * Whether an event of the page belongs to the host: the app is embedded as an
 * element and the event happened outside `<ihub-app>`.
 *
 * @param {Event} event
 * @returns {boolean} always false on iHub's own page
 */
export function isOutsideElementEmbed(event) {
  return elementEmbed && !event.composedPath().some(node => node.localName === 'ihub-app');
}
