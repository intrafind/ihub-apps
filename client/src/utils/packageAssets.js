// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The client's own static files (fonts, icons, logos, `vad/`) when the app runs
 * from the npm package `<ihub-app>`: their URLs in the host's build, by their
 * path under `public/` (`icons/apps-svg-logo.svg`). src/embed/packageAssets.js
 * imports them, so the host's bundler emits them, and registers them here. A
 * path that is not one of them, such as an upload (`/uploads/…`), still comes
 * from the iHub server (runtimeBasePath.buildAssetUrl).
 */

let packageAssets = null;

/**
 * @param {Record<string, string>|null} assets - URLs by path under `public/`
 */
export function setPackageAssets(assets) {
  packageAssets = assets;
}

/**
 * The URL of a static file of the npm package, by its path under `public/`.
 *
 * @param {string} asset - e.g. `/icons/apps-svg-logo.svg`
 * @returns {string|null} null outside the package, or for another file
 */
export function getPackageAssetUrl(asset) {
  if (!packageAssets || typeof asset !== 'string') return null;
  const key = asset.replace(/^\/+/, '');
  return Object.hasOwn(packageAssets, key) ? packageAssets[key] : null;
}
