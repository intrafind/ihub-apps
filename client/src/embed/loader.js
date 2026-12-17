// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `bundle.js`: the one script a page without a bundler adds to use
 * `<ihub-app>` (vite.embed.umd.config.js copies this file as it is). A classic
 * script, so it needs no `type="module"`. It imports the ES build from the
 * `app/` folder next to it, wherever the page loads it from, also from another
 * server; that build loads the rest piece by piece.
 *
 * `window.IhubApp.ready` settles when `<ihub-app>` is registered, or rejects
 * when it could not be loaded, which the script's own `load` event does not tell.
 */
(() => {
  // Only known while the script runs, and only for a classic script with a src.
  const src = document.currentScript?.src;
  const ready = src
    ? import(new URL('app/ihub-app.js', src).href).then(() => undefined)
    : Promise.reject(new Error('bundle.js must be loaded with <script src="…/bundle.js">.'));
  ready.catch(error => console.error('<ihub-app>: iHub could not be loaded.', error));
  window.IhubApp = { ready };
})();
